// World Editor - LLM Generation Integration
// Connects to llama-server OpenAI-compatible API

const LLM = {
    baseUrl: localStorage.getItem('llm_baseUrl') || 'http://localhost:8080/v1',
    temperature: parseFloat(localStorage.getItem('llm_temperature')) || 0.7,
    maxTokens: parseInt(localStorage.getItem('llm_maxTokens')) || 4096,
    configPath: localStorage.getItem('llm_configPath') || '../world_config.yaml',
    connected: false,
    generating: false,
    abortController: null,
    config: null,  // Loaded config object
    configLoaded: false
};

// ============================================================================
// Config Loading
// ============================================================================

async function loadWorldConfig(path = null) {
    const configPath = path || LLM.configPath;

    try {
        const response = await fetch(configPath);
        if (!response.ok) {
            throw new Error(`Failed to load config: ${response.status}`);
        }
        const yamlText = await response.text();
        LLM.config = jsyaml.load(yamlText);
        LLM.configLoaded = true;
        console.log(`Config loaded for: ${LLM.config.metadata?.game_name || 'Unknown Game'}`);
        return LLM.config;
    } catch (e) {
        console.error('Failed to load world config:', e);
        LLM.configLoaded = false;
        LLM.config = null;
        throw new Error(`Config not available: ${e.message}. Generation disabled.`);
    }
}

function getConfigValue(path, defaultValue = '') {
    if (!LLM.config) return defaultValue;

    const parts = path.split('.');
    let current = LLM.config;

    for (const part of parts) {
        if (current && typeof current === 'object' && part in current) {
            current = current[part];
        } else {
            return defaultValue;
        }
    }
    return current;
}

function renderPrompt(template, vars = {}) {
    // Build automatic context variables
    const autoVars = {
        game_name: getConfigValue('metadata.game_name', 'Unknown Game'),
        setting_context: getConfigValue('context_builders.setting_context', ''),
        tone_requirements: getConfigValue('context_builders.tone_requirements', ''),
        dialog_philosophy: getConfigValue('context_builders.dialog_philosophy', ''),
        naming_style: getConfigValue('naming.guidance', ''),
        character_naming: (getConfigValue('naming.character', []) || []).map(s => `- ${s}`).join('\n'),
        dialog_examples: (getConfigValue('dialog_examples', []) || []).map(s => `- "${s}"`).join('\n'),
        condition_types: (getConfigValue('dialog_mechanics.condition_types', []) || []).join(', '),
        effect_types: (getConfigValue('dialog_mechanics.effect_types', []) || []).join(', ')
    };

    // Merge with provided vars (provided vars take precedence)
    const allVars = { ...autoVars, ...vars };

    // Replace {var} placeholders
    return template.replace(/\{(\w+)\}/g, (match, key) => {
        return key in allVars ? allVars[key] : match;
    });
}

function getPrompt(path) {
    const prompt = getConfigValue(`prompts.${path}`, null);
    if (!prompt) {
        console.warn(`Prompt not found: ${path}`);
        return '';
    }
    return prompt;
}

// Config-driven prompt getters
function getWorldSystemPrompt() {
    const template = getPrompt('world.system');
    return renderPrompt(template);
}

function getRegionSkeletonPrompt(count) {
    const template = getPrompt('region.skeleton.system');
    return renderPrompt(template, { count });
}

function getRegionExpansionPrompt(regionName, regionConcept) {
    const template = getPrompt('region.expansion.system');
    return renderPrompt(template, { region_name: regionName, region_concept: regionConcept });
}

function getFactionSkeletonPrompt(count) {
    const template = getPrompt('faction.skeleton.system');
    return renderPrompt(template, { count });
}

function getFactionExpansionPrompt(factionName, factionType, factionConcept, regionIds) {
    const template = getPrompt('faction.expansion.system');
    return renderPrompt(template, {
        faction_name: factionName,
        faction_type: factionType,
        faction_concept: factionConcept,
        region_ids: regionIds
    });
}

function getCharacterSkeletonPrompt(count, regionName, regionCulture, regionTensions) {
    const template = getPrompt('character.skeleton.system');
    return renderPrompt(template, {
        count,
        region_name: regionName,
        region_culture: regionCulture,
        region_tensions: regionTensions
    });
}

function getCharacterExpansionPrompt(charName, charRole, charHook, regionName, regionCulture, factionIds) {
    const template = getPrompt('character.expansion.system');
    return renderPrompt(template, {
        char_name: charName,
        char_role: charRole,
        char_hook: charHook,
        region_name: regionName,
        region_culture: regionCulture,
        faction_ids: factionIds
    });
}

function getDialogSystemPrompt(charName, charRole, charPersonality, charSpeech, charKnowledge) {
    const template = getPrompt('dialog.system');
    return renderPrompt(template, {
        char_name: charName,
        char_role: charRole,
        char_personality: charPersonality,
        char_speech: charSpeech,
        char_knowledge: charKnowledge
    });
}

// ============================================================================
// Connection Management
// ============================================================================

async function checkLLMConnection() {
    const dot = document.getElementById('llm-dot');
    const text = document.getElementById('llm-status-text');
    try {
        const response = await fetch(`${LLM.baseUrl}/models`, { method: 'GET' });
        if (response.ok) {
            LLM.connected = true;
            dot.classList.add('connected');
            text.textContent = 'LLM: Connected';
        } else {
            throw new Error('Not OK');
        }
    } catch (e) {
        LLM.connected = false;
        dot.classList.remove('connected');
        text.textContent = 'LLM: Not connected';
    }
}

setInterval(checkLLMConnection, 30000);

// ============================================================================
// Settings Modal
// ============================================================================

function openSettingsModal() {
    const modal = document.getElementById('modal-overlay');
    document.getElementById('modal-title').textContent = 'LLM Settings';
    document.getElementById('modal').classList.remove('wide');

    const configStatus = LLM.configLoaded
        ? `<span style="color:var(--success)">Loaded: ${getConfigValue('metadata.game_name', 'Unknown')}</span>`
        : '<span style="color:var(--danger)">Not loaded</span>';

    document.getElementById('modal-body').innerHTML = `
        <div class="form-group">
            <label>API Endpoint</label>
            <input type="text" class="form-control" id="settings-url" value="${escapeHtml(LLM.baseUrl)}" placeholder="http://localhost:8080/v1">
            <p style="font-size:0.75rem;color:var(--text-muted);margin-top:4px">llama-server's OpenAI-compatible endpoint</p>
        </div>
        <div class="form-group">
            <label>World Config Path</label>
            <div style="display:flex;gap:8px;align-items:center">
                <input type="text" class="form-control" id="settings-config" value="${escapeHtml(LLM.configPath)}" placeholder="../world_config.yaml" style="flex:1">
                <button class="btn btn-sm" onclick="reloadConfig()">Reload</button>
            </div>
            <p style="font-size:0.75rem;color:var(--text-muted);margin-top:4px">Path to YAML config file. Status: ${configStatus}</p>
        </div>
        <div class="form-row">
            <div class="form-group">
                <label>Temperature</label>
                <input type="number" class="form-control" id="settings-temp" value="${LLM.temperature}" min="0" max="2" step="0.1">
            </div>
            <div class="form-group">
                <label>Max Tokens</label>
                <input type="number" class="form-control" id="settings-tokens" value="${LLM.maxTokens}" min="256" max="8192">
            </div>
        </div>
        <div class="form-group" style="margin-top:20px">
            <button class="btn" onclick="checkLLMConnection()">Test Connection</button>
            <span style="margin-left:10px;font-size:0.85rem" id="connection-test-result"></span>
        </div>
    `;

    const confirmBtn = document.getElementById('modal-confirm');
    confirmBtn.textContent = 'Save Settings';
    confirmBtn.className = 'btn btn-primary';
    confirmBtn.onclick = saveSettings;
    document.getElementById('modal-footer').style.display = 'flex';
    modal.classList.add('visible');
}

async function reloadConfig() {
    const configPath = document.getElementById('settings-config')?.value || LLM.configPath;
    try {
        await loadWorldConfig(configPath);
        alert(`Config loaded successfully: ${getConfigValue('metadata.game_name', 'Unknown Game')}`);
        // Refresh the modal to show updated status
        openSettingsModal();
    } catch (e) {
        alert(`Failed to load config: ${e.message}`);
    }
}

function saveSettings() {
    LLM.baseUrl = document.getElementById('settings-url').value;
    LLM.configPath = document.getElementById('settings-config').value;
    LLM.temperature = parseFloat(document.getElementById('settings-temp').value);
    LLM.maxTokens = parseInt(document.getElementById('settings-tokens').value);

    localStorage.setItem('llm_baseUrl', LLM.baseUrl);
    localStorage.setItem('llm_configPath', LLM.configPath);
    localStorage.setItem('llm_temperature', LLM.temperature);
    localStorage.setItem('llm_maxTokens', LLM.maxTokens);

    closeModal();
    checkLLMConnection();
}


// ============================================================================
// JSON Schemas for structured output
// ============================================================================

const SCHEMAS = {
    region: {
        type: "object",
        properties: {
            id: { type: "string", description: "Unique ID: region_{lowercase_slug}" },
            name: { type: "string" },
            description: { type: "string", description: "2-3 paragraphs describing the region" },
            climate: { type: "string" },
            dominant_culture: { type: "string" },
            economic_base: { type: "array", items: { type: "string" } },
            current_tensions: { type: "array", items: { type: "string" } }
        },
        required: ["id", "name", "description", "climate", "dominant_culture", "economic_base", "current_tensions"]
    },
    faction: {
        type: "object",
        properties: {
            id: { type: "string", description: "Unique ID: faction_{lowercase_slug}" },
            name: { type: "string" },
            motto: { type: "string" },
            description: { type: "string" },
            goals: { type: "array", items: { type: "string" } },
            methods: { type: "array", items: { type: "string" } },
            values: { type: "array", items: { type: "string" } },
            resources: { type: "array", items: { type: "string" } },
            weaknesses: { type: "array", items: { type: "string" } }
        },
        required: ["id", "name", "description", "goals", "methods", "values", "resources", "weaknesses"]
    },
    character: {
        type: "object",
        properties: {
            id: { type: "string", description: "Unique ID: char_{lowercase_slug}" },
            name: { type: "string" },
            title: { type: "string" },
            age: { type: "integer" },
            role: { type: "string" },
            personality_traits: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 5 },
            speech_patterns: { type: "array", items: { type: "string" } },
            knowledge_domains: { type: "array", items: { type: "string" } },
            background: {
                type: "object",
                properties: {
                    formative_events: { type: "array", items: { type: "string" } },
                    skills_learned: { type: "array", items: { type: "string" } },
                    secrets: { type: "array", items: { type: "string" } }
                }
            }
        },
        required: ["id", "name", "role", "personality_traits", "speech_patterns", "knowledge_domains", "background"]
    },
    dialogTree: {
        type: "object",
        properties: {
            root: {
                type: "object",
                properties: {
                    id: { type: "string" },
                    speaker: { type: "string", enum: ["npc", "player"] },
                    text: { type: "string" },
                    emotion: { type: "string" },
                    conditions: { type: "array" },
                    effects: { type: "array" },
                    children: { type: "array" }
                },
                required: ["id", "speaker", "text", "children"]
            }
        },
        required: ["root"]
    }
};

// ============================================================================
// LLM API Calls
// ============================================================================

async function generateWithLLM(systemPrompt, userPrompt, schema, logElement) {
    if (!LLM.connected) {
        throw new Error('LLM not connected. Check settings.');
    }

    LLM.generating = true;
    LLM.abortController = new AbortController();

    const fullSystem = `${systemPrompt}

=== CRITICAL OUTPUT REQUIREMENT ===
You MUST respond with ONLY valid JSON matching this schema:
${JSON.stringify(schema, null, 2)}

No markdown, no prose, no explanations. Your entire response must be a single JSON object.`;

    try {
        logMessage(logElement, 'Sending request to LLM...', 'info');

        const response = await fetch(`${LLM.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: LLM.abortController.signal,
            body: JSON.stringify({
                model: 'local-model',
                messages: [
                    { role: 'system', content: fullSystem },
                    { role: 'user', content: userPrompt }
                ],
                max_tokens: LLM.maxTokens,
                temperature: LLM.temperature,
                response_format: { type: 'json_object' }
            })
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${await response.text()}`);
        }

        const data = await response.json();
        const content = data.choices?.[0]?.message?.content;

        if (!content) {
            throw new Error('Empty response from LLM');
        }

        logMessage(logElement, 'Parsing response...', 'info');

        // Try to extract JSON from the response
        let jsonStr = content.trim();
        // Handle markdown code blocks
        if (jsonStr.startsWith('```')) {
            jsonStr = jsonStr.replace(/```json?\n?/g, '').replace(/```$/g, '').trim();
        }

        const result = JSON.parse(jsonStr);
        logMessage(logElement, 'Generation successful!', 'success');
        return result;

    } catch (e) {
        if (e.name === 'AbortError') {
            logMessage(logElement, 'Generation cancelled.', 'info');
            return null;
        }
        logMessage(logElement, `Error: ${e.message}`, 'error');
        throw e;
    } finally {
        LLM.generating = false;
        LLM.abortController = null;
    }
}

function logMessage(element, message, type = '') {
    if (!element) return;
    const span = document.createElement('span');
    span.className = type;
    span.textContent = `[${new Date().toLocaleTimeString()}] ${message}\n`;
    element.appendChild(span);
    element.scrollTop = element.scrollHeight;
}

function cancelGeneration() {
    if (LLM.abortController) {
        LLM.abortController.abort();
    }
}

// ============================================================================
// Generate New Entities
// ============================================================================

function openGenerateModal(type) {
    if (!LLM.connected) {
        alert('LLM not connected. Check Settings.');
        return;
    }

    const modal = document.getElementById('modal-overlay');
    document.getElementById('modal-title').textContent = `Generate ${type.charAt(0).toUpperCase() + type.slice(1)}s`;
    document.getElementById('modal').classList.add('wide');

    let optionsHtml = '';
    switch (type) {
        case 'region':
            optionsHtml = `
                <div class="form-group">
                    <label>Number to Generate</label>
                    <input type="number" class="form-control" id="gen-count" value="1" min="1" max="5">
                </div>
                <div class="form-group">
                    <label>Theme Hints (optional)</label>
                    <input type="text" class="form-control" id="gen-hints" placeholder="e.g., coastal, mountainous, urban ruins">
                </div>`;
            break;
        case 'faction':
            optionsHtml = `
                <div class="form-group">
                    <label>Number to Generate</label>
                    <input type="number" class="form-control" id="gen-count" value="1" min="1" max="5">
                </div>
                <div class="form-group">
                    <label>Faction Type Hint (optional)</label>
                    <input type="text" class="form-control" id="gen-hints" placeholder="e.g., merchant guild, religious order">
                </div>
                <div class="form-group">
                    <label>Headquarters Region</label>
                    <select class="form-control" id="gen-region">
                        <option value="">Any/Random</option>
                        ${worldData.regions?.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}
                    </select>
                </div>`;
            break;
        case 'character':
            optionsHtml = `
                <div class="form-group">
                    <label>Number to Generate</label>
                    <input type="number" class="form-control" id="gen-count" value="1" min="1" max="10">
                </div>
                <div class="form-group">
                    <label>Region</label>
                    <select class="form-control" id="gen-region" required>
                        <option value="">Select region...</option>
                        ${worldData.regions?.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label>Role Hints (optional)</label>
                    <input type="text" class="form-control" id="gen-hints" placeholder="e.g., blacksmith, merchant, guard">
                </div>`;
            break;
        case 'dialog':
            optionsHtml = `
                <div class="form-group">
                    <label>Character</label>
                    <select class="form-control" id="gen-character" required>
                        <option value="">Select character...</option>
                        ${worldData.characters?.map(c => `<option value="${c.id}">${c.name} (${c.role})</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label>Dialog Context</label>
                    <input type="text" class="form-control" id="gen-context" value="on_interact" placeholder="on_interact, quest_start, etc.">
                </div>`;
            break;
    }

    document.getElementById('modal-body').innerHTML = `
        ${optionsHtml}
        <div class="form-group" style="margin-top:20px">
            <label>Generation Log</label>
            <div class="generation-log" id="gen-log"></div>
        </div>
    `;

    const confirmBtn = document.getElementById('modal-confirm');
    confirmBtn.textContent = 'Generate';
    confirmBtn.className = 'btn btn-generate';
    confirmBtn.onclick = () => runGeneration(type);
    document.getElementById('modal-footer').innerHTML = `
        <button class="btn" onclick="closeModal()">Cancel</button>
        <button class="btn btn-danger" onclick="cancelGeneration()" style="display:none" id="gen-cancel">Stop</button>
        <button class="btn btn-generate" id="modal-confirm" onclick="runGeneration('${type}')">Generate</button>
    `;
    modal.classList.add('visible');
}

async function runGeneration(type) {
    const logEl = document.getElementById('gen-log');
    const cancelBtn = document.getElementById('gen-cancel');
    const confirmBtn = document.getElementById('modal-confirm');

    cancelBtn.style.display = 'inline-block';
    confirmBtn.disabled = true;
    logEl.innerHTML = '';

    try {
        switch (type) {
            case 'region': await generateRegions(logEl); break;
            case 'faction': await generateFactions(logEl); break;
            case 'character': await generateCharacters(logEl); break;
            case 'dialog': await generateDialog(logEl); break;
        }
    } catch (e) {
        logMessage(logEl, `Generation failed: ${e.message}`, 'error');
    }

    cancelBtn.style.display = 'none';
    confirmBtn.disabled = false;
}

async function generateRegions(logEl) {
    // Ensure config is loaded
    if (!LLM.configLoaded) {
        try {
            await loadWorldConfig();
        } catch (e) {
            logMessage(logEl, `Config not loaded: ${e.message}`, 'error');
            return;
        }
    }

    const count = parseInt(document.getElementById('gen-count').value) || 1;
    const hints = document.getElementById('gen-hints').value;

    const existingNames = worldData.regions?.map(r => r.name).join(', ') || 'none';
    const gameName = getConfigValue('metadata.game_name', 'Unknown Game');

    for (let i = 0; i < count; i++) {
        logMessage(logEl, `Generating region ${i + 1}/${count}...`);

        const userPrompt = `Create a unique region for ${gameName}.
${hints ? `Theme hints: ${hints}` : ''}
Existing regions (make this one different): ${existingNames}
World name: ${worldData.world?.name || gameName}`;

        const systemPrompt = getWorldSystemPrompt() + '\n\n' + getRegionSkeletonPrompt(1);

        const result = await generateWithLLM(
            systemPrompt,
            userPrompt,
            SCHEMAS.region,
            logEl
        );

        if (result) {
            result.world_id = worldData.world?.id || '';
            result.faction_ids = [];
            if (!worldData.regions) worldData.regions = [];
            worldData.regions.push(result);
            logMessage(logEl, `Created region: ${result.name}`, 'success');
            markUnsaved();
            buildNavigation();
        }
    }

    logMessage(logEl, 'Region generation complete!', 'success');
}

async function generateFactions(logEl) {
    // Ensure config is loaded
    if (!LLM.configLoaded) {
        try {
            await loadWorldConfig();
        } catch (e) {
            logMessage(logEl, `Config not loaded: ${e.message}`, 'error');
            return;
        }
    }

    const count = parseInt(document.getElementById('gen-count').value) || 1;
    const hints = document.getElementById('gen-hints').value;
    const regionId = document.getElementById('gen-region').value;

    const existingNames = worldData.factions?.map(f => f.name).join(', ') || 'none';
    const regionIds = worldData.regions?.map(r => r.id) || [];
    const gameName = getConfigValue('metadata.game_name', 'Unknown Game');

    for (let i = 0; i < count; i++) {
        logMessage(logEl, `Generating faction ${i + 1}/${count}...`);

        const userPrompt = `Create a unique faction for ${gameName}.
${hints ? `Type hints: ${hints}` : ''}
Existing factions (make this one different): ${existingNames}
Available region IDs for headquarters: ${regionIds.join(', ')}
${regionId ? `Preferred headquarters: ${regionId}` : ''}`;

        const systemPrompt = getWorldSystemPrompt() + '\n\n' + getFactionSkeletonPrompt(1);

        const result = await generateWithLLM(
            systemPrompt,
            userPrompt,
            SCHEMAS.faction,
            logEl
        );

        if (result) {
            result.headquarters_region_id = regionId || (regionIds.length ? regionIds[Math.floor(Math.random() * regionIds.length)] : null);
            result.relations = [];
            if (!worldData.factions) worldData.factions = [];
            worldData.factions.push(result);
            logMessage(logEl, `Created faction: ${result.name}`, 'success');
            markUnsaved();
            buildNavigation();
        }
    }

    logMessage(logEl, 'Faction generation complete!', 'success');
}

async function generateCharacters(logEl) {
    // Ensure config is loaded
    if (!LLM.configLoaded) {
        try {
            await loadWorldConfig();
        } catch (e) {
            logMessage(logEl, `Config not loaded: ${e.message}`, 'error');
            return;
        }
    }

    const count = parseInt(document.getElementById('gen-count').value) || 1;
    const regionId = document.getElementById('gen-region').value;
    const hints = document.getElementById('gen-hints').value;

    if (!regionId) {
        logMessage(logEl, 'Please select a region.', 'error');
        return;
    }

    const region = worldData.regions?.find(r => r.id === regionId);
    if (!region) {
        logMessage(logEl, 'Region not found.', 'error');
        return;
    }

    const existingInRegion = worldData.characters?.filter(c => c.region_id === regionId).map(c => `${c.name} (${c.role})`).join(', ') || 'none';

    for (let i = 0; i < count; i++) {
        logMessage(logEl, `Generating character ${i + 1}/${count}...`);

        const userPrompt = `Create a unique character for ${region.name}.
${hints ? `Role hints: ${hints}` : ''}
Existing characters in this region (use different names and roles): ${existingInRegion}`;

        const systemPrompt = getWorldSystemPrompt() + '\n\n' +
            getCharacterSkeletonPrompt(1, region.name, region.dominant_culture || 'varied', region.current_tensions || []);

        const result = await generateWithLLM(
            systemPrompt,
            userPrompt,
            SCHEMAS.character,
            logEl
        );

        if (result) {
            result.region_id = regionId;
            result.faction_ids = [];
            if (!result.background) result.background = { formative_events: [], skills_learned: [], secrets: [], birthplace_region_id: regionId };
            if (!worldData.characters) worldData.characters = [];
            worldData.characters.push(result);
            logMessage(logEl, `Created character: ${result.name} (${result.role})`, 'success');
            markUnsaved();
            buildNavigation();
        }
    }

    logMessage(logEl, 'Character generation complete!', 'success');
}

async function generateDialog(logEl) {
    // Ensure config is loaded
    if (!LLM.configLoaded) {
        try {
            await loadWorldConfig();
        } catch (e) {
            logMessage(logEl, `Config not loaded: ${e.message}`, 'error');
            return;
        }
    }

    const charId = document.getElementById('gen-character').value;
    const context = document.getElementById('gen-context').value || 'on_interact';

    if (!charId) {
        logMessage(logEl, 'Please select a character.', 'error');
        return;
    }

    const char = worldData.characters?.find(c => c.id === charId);
    if (!char) {
        logMessage(logEl, 'Character not found.', 'error');
        return;
    }

    logMessage(logEl, `Generating dialog for ${char.name}...`);

    const userPrompt = `Create a dialog tree for ${char.name} in context: ${context}

Character details:
- Role: ${char.role}
- Personality: ${char.personality_traits?.join(', ') || 'unknown'}
- Speech patterns: ${char.speech_patterns?.join(', ') || 'normal'}
- Knowledge: ${char.knowledge_domains?.join(', ') || 'general'}
- Secrets: ${char.background?.secrets?.join('; ') || 'none known'}

Create a branching conversation tree with node IDs following pattern: ${charId}_${context}_n1, ${charId}_${context}_n2, etc.`;

    const systemPrompt = getWorldSystemPrompt() + '\n\n' + getDialogSystemPrompt(
        char.name,
        char.role,
        char.personality_traits?.join(', ') || 'unknown',
        char.speech_patterns?.join(', ') || 'normal',
        char.knowledge_domains?.join(', ') || 'general'
    );

    const result = await generateWithLLM(
        systemPrompt,
        userPrompt,
        SCHEMAS.dialogTree,
        logEl
    );

    if (result) {
        const dialog = {
            id: `dialog_${charId}_${context}`,
            character_id: charId,
            context: context,
            root: result.root
        };
        if (!worldData.dialog_trees) worldData.dialog_trees = [];
        // Remove existing dialog with same id
        worldData.dialog_trees = worldData.dialog_trees.filter(d => d.id !== dialog.id);
        worldData.dialog_trees.push(dialog);
        logMessage(logEl, `Created dialog tree for ${char.name}`, 'success');
        markUnsaved();
        buildNavigation();
    }

    logMessage(logEl, 'Dialog generation complete!', 'success');
}

// ============================================================================
// Regenerate Existing Entities
// ============================================================================

function openRegenerateModal(type, id) {
    if (!LLM.connected) {
        alert('LLM not connected. Check Settings.');
        return;
    }

    const modal = document.getElementById('modal-overlay');
    document.getElementById('modal').classList.add('wide');

    let entity, entityName;
    switch (type) {
        case 'world': entity = worldData.world; entityName = entity?.name; break;
        case 'region': entity = worldData.regions?.find(r => r.id === id); entityName = entity?.name; break;
        case 'faction': entity = worldData.factions?.find(f => f.id === id); entityName = entity?.name; break;
        case 'character': entity = worldData.characters?.find(c => c.id === id); entityName = entity?.name; break;
        case 'dialog': entity = worldData.dialog_trees?.find(d => d.id === id); entityName = worldData.characters?.find(c => c.id === entity?.character_id)?.name || id; break;
    }

    if (!entity) {
        alert('Entity not found');
        return;
    }

    document.getElementById('modal-title').textContent = `Regenerate: ${entityName}`;

    let fieldsHtml = '';
    const fields = getRegenerableFields(type, entity);
    fields.forEach(f => {
        fieldsHtml += `
            <div class="generate-option" data-field="${f.key}" onclick="toggleFieldSelection(this)">
                <h4>${f.label}</h4>
                <p>${f.description}</p>
            </div>`;
    });

    document.getElementById('modal-body').innerHTML = `
        <p style="margin-bottom:15px;color:var(--text-secondary)">Select fields to regenerate:</p>
        <div class="generate-options">${fieldsHtml}</div>
        <div class="form-group">
            <label>Additional Instructions (optional)</label>
            <textarea class="form-control" id="regen-instructions" placeholder="e.g., make it more mysterious, add more conflict"></textarea>
        </div>
        <div class="form-group">
            <label>Generation Log</label>
            <div class="generation-log" id="gen-log"></div>
        </div>
    `;

    document.getElementById('modal-footer').innerHTML = `
        <button class="btn" onclick="closeModal()">Cancel</button>
        <button class="btn btn-danger" onclick="cancelGeneration()" style="display:none" id="gen-cancel">Stop</button>
        <button class="btn btn-generate" id="modal-confirm" onclick="runRegeneration('${type}', '${id}')">Regenerate Selected</button>
    `;
    modal.classList.add('visible');
}

function getRegenerableFields(type, entity) {
    switch (type) {
        case 'world':
            return [
                { key: 'tagline', label: 'Tagline', description: 'One sentence elevator pitch' },
                { key: 'core_conflicts', label: 'Core Conflicts', description: 'Central tensions driving the world' },
                { key: 'magic_system', label: 'Magic System', description: 'How magic/supernatural works' },
                { key: 'taboos', label: 'Taboos', description: 'Things that do NOT exist' }
            ];
        case 'region':
            return [
                { key: 'description', label: 'Description', description: 'Full region description' },
                { key: 'climate', label: 'Climate', description: 'Weather and environment' },
                { key: 'dominant_culture', label: 'Culture', description: 'Dominant culture and customs' },
                { key: 'economic_base', label: 'Economy', description: 'What the region produces/trades' },
                { key: 'current_tensions', label: 'Tensions', description: 'Active conflicts and problems' }
            ];
        case 'faction':
            return [
                { key: 'motto', label: 'Motto', description: 'Faction slogan' },
                { key: 'description', label: 'Description', description: 'Full faction description' },
                { key: 'goals', label: 'Goals', description: 'What they want to achieve' },
                { key: 'methods', label: 'Methods', description: 'How they pursue goals' },
                { key: 'values', label: 'Values', description: 'Core beliefs' },
                { key: 'resources', label: 'Resources', description: 'What they control' },
                { key: 'weaknesses', label: 'Weaknesses', description: 'Vulnerabilities' },
                { key: 'relations', label: 'Relations', description: 'Relationships with other factions' }
            ];
        case 'character':
            return [
                { key: 'personality_traits', label: 'Personality', description: 'Character traits' },
                { key: 'speech_patterns', label: 'Speech', description: 'How they talk' },
                { key: 'knowledge_domains', label: 'Knowledge', description: 'What they know about' },
                { key: 'background', label: 'Background', description: 'History, events, skills, secrets' }
            ];
        case 'dialog':
            return [
                { key: 'root', label: 'Full Dialog Tree', description: 'Entire conversation tree' }
            ];
        default:
            return [];
    }
}

function toggleFieldSelection(element) {
    element.classList.toggle('selected');
}

async function runRegeneration(type, id) {
    // Ensure config is loaded
    if (!LLM.configLoaded) {
        try {
            await loadWorldConfig();
        } catch (e) {
            alert(`Config not loaded: ${e.message}`);
            return;
        }
    }

    const selectedFields = Array.from(document.querySelectorAll('.generate-option.selected')).map(el => el.dataset.field);

    if (selectedFields.length === 0) {
        alert('Please select at least one field to regenerate.');
        return;
    }

    const logEl = document.getElementById('gen-log');
    const cancelBtn = document.getElementById('gen-cancel');
    const confirmBtn = document.getElementById('modal-confirm');
    const instructions = document.getElementById('regen-instructions').value;

    cancelBtn.style.display = 'inline-block';
    confirmBtn.disabled = true;
    logEl.innerHTML = '';

    try {
        let entity;
        switch (type) {
            case 'world': entity = worldData.world; break;
            case 'region': entity = worldData.regions?.find(r => r.id === id); break;
            case 'faction': entity = worldData.factions?.find(f => f.id === id); break;
            case 'character': entity = worldData.characters?.find(c => c.id === id); break;
            case 'dialog': entity = worldData.dialog_trees?.find(d => d.id === id); break;
        }

        if (!entity) throw new Error('Entity not found');

        for (const field of selectedFields) {
            logMessage(logEl, `Regenerating ${field}...`);

            const schema = { type: "object", properties: {} };
            schema.properties[field] = getFieldSchema(type, field);

            const userPrompt = buildRegenerationPrompt(type, entity, field, instructions);

            const result = await generateWithLLM(
                getWorldSystemPrompt(),
                userPrompt,
                schema,
                logEl
            );

            if (result && result[field] !== undefined) {
                entity[field] = result[field];
                logMessage(logEl, `Updated ${field}`, 'success');
            }
        }

        markUnsaved();
        buildNavigation();

        // Refresh the view
        switch (type) {
            case 'world': showOverview(); break;
            case 'region': showRegion(id); break;
            case 'faction': showFaction(id); break;
            case 'character': showCharacter(id); break;
            case 'dialog': showDialog(id); break;
        }

        logMessage(logEl, 'Regeneration complete!', 'success');

    } catch (e) {
        logMessage(logEl, `Error: ${e.message}`, 'error');
    }

    cancelBtn.style.display = 'none';
    confirmBtn.disabled = false;
}

function getFieldSchema(type, field) {
    if (field === 'relations') {
        return {
            type: "array",
            items: {
                type: "object",
                properties: {
                    target_faction_id: { type: "string" },
                    disposition: { type: "string", enum: ["hostile", "unfriendly", "neutral", "friendly", "allied"] },
                    reason: { type: "string" }
                }
            }
        };
    }
    if (field === 'background') {
        return {
            type: "object",
            properties: {
                formative_events: { type: "array", items: { type: "string" } },
                skills_learned: { type: "array", items: { type: "string" } },
                secrets: { type: "array", items: { type: "string" } }
            }
        };
    }
    if (field === 'root') {
        return SCHEMAS.dialogTree.properties.root;
    }
    if (['goals', 'methods', 'values', 'resources', 'weaknesses', 'economic_base', 'current_tensions', 'core_conflicts', 'taboos', 'personality_traits', 'speech_patterns', 'knowledge_domains', 'tone'].includes(field)) {
        return { type: "array", items: { type: "string" } };
    }
    return { type: "string" };
}

function buildRegenerationPrompt(type, entity, field, instructions) {
    let context = `Regenerate the "${field}" field for this ${type}.\n\n`;

    context += `Current entity:\n${JSON.stringify(entity, null, 2)}\n\n`;

    if (type === 'faction' && field === 'relations') {
        const otherFactions = worldData.factions?.filter(f => f.id !== entity.id) || [];
        context += `Available factions to have relations with:\n`;
        otherFactions.forEach(f => {
            context += `- ${f.id}: ${f.name} - ${f.goals?.[0] || 'unknown goals'}\n`;
        });
    }

    if (instructions) {
        context += `\nAdditional instructions: ${instructions}\n`;
    }

    context += `\nGenerate only the "${field}" field as JSON.`;

    return context;
}

// Initialize on load
checkLLMConnection();

// Try to load config on startup (non-blocking)
loadWorldConfig().catch(e => {
    console.warn('Config not available on startup:', e.message);
    console.warn('Generation features will require config. Check Settings to configure.');
});
