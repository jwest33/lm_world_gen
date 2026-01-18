// World Editor - Core Functionality
// Handles viewing, editing, saving, and navigation

let worldData = null;
let currentView = null;
let hasUnsavedChanges = false;

// ============================================================================
// Initialization
// ============================================================================

document.getElementById('file-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
        const text = await file.text();
        worldData = JSON.parse(text);
        initializeViewer();
        document.getElementById('save-btn').style.display = 'inline-block';
    } catch (err) {
        alert('Error loading file: ' + err.message);
    }
});

document.getElementById('search-input').addEventListener('input', (e) => {
    const query = e.target.value.toLowerCase();
    if (!worldData || query.length < 2) {
        if (query.length === 0) resetNavHighlights();
        return;
    }
    highlightSearchResults(query);
});

function highlightSearchResults(query) {
    document.querySelectorAll('.nav-item').forEach(item => {
        item.style.background = item.textContent.toLowerCase().includes(query) ? 'var(--bg-hover)' : '';
    });
}

function resetNavHighlights() {
    document.querySelectorAll('.nav-item').forEach(item => {
        if (!item.classList.contains('active')) item.style.background = '';
    });
}

function markUnsaved() {
    hasUnsavedChanges = true;
    document.getElementById('unsaved-indicator').classList.add('visible');
}

function markSaved() {
    hasUnsavedChanges = false;
    document.getElementById('unsaved-indicator').classList.remove('visible');
}

function initializeViewer() {
    if (!worldData) return;
    if (worldData.world) {
        document.getElementById('world-name').textContent = worldData.world.name || 'Unnamed World';
        document.getElementById('world-tagline').textContent = worldData.world.tagline || '';
    }
    buildNavigation();
    showOverview();
    markSaved();
    if (typeof checkLLMConnection === 'function') checkLLMConnection();
}

// ============================================================================
// Navigation
// ============================================================================

function buildNavigation() {
    const nav = document.getElementById('nav-sections');
    nav.innerHTML = '';

    nav.appendChild(createNavSection('Overview', [
        { id: 'overview', name: 'World Overview', type: 'overview' },
        { id: 'stats', name: 'Statistics', type: 'stats' }
    ], false, false));

    if (worldData.regions) {
        nav.appendChild(createNavSection('Regions',
            worldData.regions.map(r => ({ id: r.id, name: r.name, subtitle: r.climate, type: 'region' })),
            true, true, 'region'));
    }

    if (worldData.factions) {
        nav.appendChild(createNavSection('Factions',
            worldData.factions.map(f => ({ id: f.id, name: f.name, subtitle: f.motto, type: 'faction' })),
            true, true, 'faction'));
    }

    if (worldData.characters) {
        nav.appendChild(createNavSection('Characters',
            worldData.characters.map(c => ({ id: c.id, name: c.name, subtitle: c.role, type: 'character' })),
            true, true, 'character'));
    }

    if (worldData.dialog_trees) {
        nav.appendChild(createNavSection('Dialog Trees',
            worldData.dialog_trees.map(d => {
                const char = worldData.characters?.find(c => c.id === d.character_id);
                return { id: d.id, name: char?.name || d.character_id, subtitle: d.context, type: 'dialog' };
            }),
            true, true, 'dialog'));
    }

    if (worldData.canonical_facts?.length) {
        nav.appendChild(createNavSection('Data', [
            { id: 'facts', name: 'Canonical Facts', subtitle: `${worldData.canonical_facts.length} facts`, type: 'facts' }
        ], false, false));
    }
}

function createNavSection(title, items, collapsed = false, canAdd = false, addType = null) {
    const section = document.createElement('div');
    section.className = 'nav-section' + (collapsed ? '' : ' expanded');

    const header = document.createElement('div');
    header.className = 'nav-section-header';

    let buttons = `<span class="count">${items.length}</span>`;
    if (canAdd) {
        buttons += `<span class="gen-btn" onclick="event.stopPropagation(); openGenerateModal('${addType}')">Gen</span>`;
        buttons += `<span class="add-btn" onclick="event.stopPropagation(); createNew('${addType}')">+</span>`;
    }
    header.innerHTML = `<span>${title}</span><span class="header-right">${buttons}</span>`;
    header.onclick = (e) => {
        if (!e.target.classList.contains('add-btn') && !e.target.classList.contains('gen-btn')) {
            section.classList.toggle('expanded');
        }
    };
    section.appendChild(header);

    const itemsContainer = document.createElement('div');
    itemsContainer.className = 'nav-items';

    items.forEach(item => {
        const navItem = document.createElement('div');
        navItem.className = 'nav-item';
        navItem.dataset.id = item.id;
        navItem.dataset.type = item.type;

        const canDelete = ['region', 'faction', 'character', 'dialog'].includes(item.type);
        navItem.innerHTML = `
            <div><span>${truncate(item.name, 22)}</span>${item.subtitle ? `<span class="subtitle">${truncate(item.subtitle, 25)}</span>` : ''}</div>
            ${canDelete ? `<span class="delete-btn" onclick="event.stopPropagation(); deleteEntity('${item.type}', '${item.id}')">X</span>` : ''}
        `;
        navItem.onclick = (e) => {
            if (e.target.classList.contains('delete-btn')) return;
            document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
            navItem.classList.add('active');
            showEntity(item.type, item.id);
        };
        itemsContainer.appendChild(navItem);
    });

    section.appendChild(itemsContainer);
    return section;
}

// ============================================================================
// Entity CRUD
// ============================================================================

function createNew(type) {
    const modal = document.getElementById('modal-overlay');
    const title = document.getElementById('modal-title');
    const body = document.getElementById('modal-body');
    const confirmBtn = document.getElementById('modal-confirm');
    document.getElementById('modal').classList.remove('wide');

    title.textContent = `Create New ${type.charAt(0).toUpperCase() + type.slice(1)}`;

    let html = '';
    switch (type) {
        case 'region':
            html = `
                <div class="form-group"><label>Name</label><input type="text" class="form-control" id="new-name" placeholder="Region name"></div>
                <div class="form-group"><label>ID (auto)</label><input type="text" class="form-control" id="new-id" readonly></div>`;
            break;
        case 'faction':
            html = `
                <div class="form-group"><label>Name</label><input type="text" class="form-control" id="new-name" placeholder="Faction name"></div>
                <div class="form-group"><label>ID (auto)</label><input type="text" class="form-control" id="new-id" readonly></div>
                <div class="form-group"><label>Headquarters</label><select class="form-control" id="new-region">
                    <option value="">Select region...</option>
                    ${worldData.regions?.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}
                </select></div>`;
            break;
        case 'character':
            html = `
                <div class="form-group"><label>Name</label><input type="text" class="form-control" id="new-name" placeholder="Character name"></div>
                <div class="form-group"><label>ID (auto)</label><input type="text" class="form-control" id="new-id" readonly></div>
                <div class="form-group"><label>Role</label><input type="text" class="form-control" id="new-role" placeholder="merchant, guard, etc."></div>
                <div class="form-group"><label>Region</label><select class="form-control" id="new-region">
                    <option value="">Select region...</option>
                    ${worldData.regions?.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}
                </select></div>`;
            break;
        case 'dialog':
            html = `
                <div class="form-group"><label>Character</label><select class="form-control" id="new-character">
                    <option value="">Select character...</option>
                    ${worldData.characters?.map(c => `<option value="${c.id}">${c.name} (${c.role})</option>`).join('')}
                </select></div>
                <div class="form-group"><label>Context</label><input type="text" class="form-control" id="new-context" placeholder="on_interact, quest_start, etc."></div>`;
            break;
    }
    body.innerHTML = html;

    const nameInput = document.getElementById('new-name');
    const idInput = document.getElementById('new-id');
    if (nameInput && idInput) {
        nameInput.oninput = () => {
            const prefix = type === 'character' ? 'char' : type;
            idInput.value = `${prefix}_${nameInput.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`;
        };
    }

    confirmBtn.textContent = 'Create';
    confirmBtn.className = 'btn btn-primary';
    confirmBtn.onclick = () => confirmCreate(type);
    document.getElementById('modal-footer').style.display = 'flex';
    modal.classList.add('visible');
}

function confirmCreate(type) {
    let newEntity = null;

    switch (type) {
        case 'region':
            newEntity = {
                id: document.getElementById('new-id').value || `region_${Date.now()}`,
                world_id: worldData.world?.id || '',
                name: document.getElementById('new-name').value || 'New Region',
                description: '', climate: '', dominant_culture: '',
                economic_base: [], current_tensions: [], faction_ids: []
            };
            if (!worldData.regions) worldData.regions = [];
            worldData.regions.push(newEntity);
            break;
        case 'faction':
            newEntity = {
                id: document.getElementById('new-id').value || `faction_${Date.now()}`,
                name: document.getElementById('new-name').value || 'New Faction',
                motto: '', description: '', goals: [], methods: [], values: [],
                resources: [], weaknesses: [],
                headquarters_region_id: document.getElementById('new-region').value || null,
                relations: []
            };
            if (!worldData.factions) worldData.factions = [];
            worldData.factions.push(newEntity);
            break;
        case 'character':
            newEntity = {
                id: document.getElementById('new-id').value || `char_${Date.now()}`,
                name: document.getElementById('new-name').value || 'New Character',
                title: null, age: null, faction_ids: [],
                region_id: document.getElementById('new-region').value || '',
                role: document.getElementById('new-role').value || 'villager',
                personality_traits: [], speech_patterns: [], knowledge_domains: [],
                background: { birthplace_region_id: null, formative_events: [], skills_learned: [], secrets: [] }
            };
            if (!worldData.characters) worldData.characters = [];
            worldData.characters.push(newEntity);
            break;
        case 'dialog':
            const charId = document.getElementById('new-character').value;
            const context = document.getElementById('new-context').value || 'on_interact';
            newEntity = {
                id: `dialog_${charId}_${context}`,
                character_id: charId,
                context: context,
                root: { id: `${charId}_${context}_n1`, speaker: 'npc', text: 'Hello, traveler.', emotion: null, conditions: [], effects: [], children: [] }
            };
            if (!worldData.dialog_trees) worldData.dialog_trees = [];
            worldData.dialog_trees.push(newEntity);
            break;
    }

    closeModal();
    markUnsaved();
    buildNavigation();
    if (newEntity) showEntity(type, newEntity.id);
}

function deleteEntity(type, id) {
    if (!confirm(`Delete this ${type}?`)) return;

    switch (type) {
        case 'region': worldData.regions = worldData.regions.filter(r => r.id !== id); break;
        case 'faction': worldData.factions = worldData.factions.filter(f => f.id !== id); break;
        case 'character':
            worldData.characters = worldData.characters.filter(c => c.id !== id);
            worldData.dialog_trees = worldData.dialog_trees?.filter(d => d.character_id !== id) || [];
            break;
        case 'dialog': worldData.dialog_trees = worldData.dialog_trees.filter(d => d.id !== id); break;
    }

    markUnsaved();
    buildNavigation();
    showOverview();
}

function closeModal() {
    document.getElementById('modal-overlay').classList.remove('visible');
}

// ============================================================================
// View Renderers
// ============================================================================

function showEntity(type, id) {
    currentView = { type, id };
    switch (type) {
        case 'overview': showOverview(); break;
        case 'stats': showStats(); break;
        case 'region': showRegion(id); break;
        case 'faction': showFaction(id); break;
        case 'character': showCharacter(id); break;
        case 'dialog': showDialog(id); break;
        case 'facts': showFacts(); break;
    }
}

function showOverview() {
    const w = worldData.world;
    if (!w) {
        document.getElementById('content').innerHTML = '<div class="welcome"><p>No world data found.</p></div>';
        return;
    }
    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header">
                <h2>${w.name}</h2>
                <div class="actions">
                    <span class="badge">${w.id}</span>
                    <button class="btn btn-sm btn-generate" onclick="openRegenerateModal('world', '${w.id}')">Regen</button>
                    <button class="btn btn-sm" onclick="editWorld()">Edit</button>
                </div>
            </div>
            <div class="card-body">
                <div class="card-section"><h3>Tagline</h3><p>${w.tagline || 'Not set'}</p></div>
                <div class="card-section"><h3>Tone</h3><div class="tags">${w.tone?.map(t => `<span class="tag gold">${t}</span>`).join('') || 'Not specified'}</div></div>
                <div class="card-section"><h3>Core Conflicts</h3>${w.core_conflicts?.map(c => `<div class="list-item"><span class="title">${c}</span></div>`).join('') || '<p>None</p>'}</div>
                <div class="card-section"><h3>Magic System</h3><p>${w.magic_system || 'Not defined'}</p></div>
                <div class="card-section"><h3>Technology Level</h3><p>${w.technology_level || 'Not defined'}</p></div>
                <div class="card-section"><h3>Taboos</h3><div class="tags">${w.taboos?.map(t => `<span class="tag">${t}</span>`).join('') || 'None'}</div></div>
            </div>
        </div>`;
}

function showStats() {
    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header"><h2>Statistics</h2></div>
            <div class="card-body">
                <div class="stats-grid">
                    <div class="stat-card"><div class="value">${worldData.regions?.length || 0}</div><div class="label">Regions</div></div>
                    <div class="stat-card"><div class="value">${worldData.factions?.length || 0}</div><div class="label">Factions</div></div>
                    <div class="stat-card"><div class="value">${worldData.characters?.length || 0}</div><div class="label">Characters</div></div>
                    <div class="stat-card"><div class="value">${worldData.dialog_trees?.length || 0}</div><div class="label">Dialogs</div></div>
                    <div class="stat-card"><div class="value">${worldData.canonical_facts?.length || 0}</div><div class="label">Facts</div></div>
                </div>
                <div class="card-section" style="margin-top: 30px;"><h3>Characters by Region</h3>${getCharsByRegionHtml()}</div>
            </div>
        </div>`;
}

function getCharsByRegionHtml() {
    const byRegion = {};
    worldData.characters?.forEach(c => {
        if (!byRegion[c.region_id]) byRegion[c.region_id] = [];
        byRegion[c.region_id].push(c);
    });
    return Object.entries(byRegion).map(([rid, chars]) => {
        const region = worldData.regions?.find(r => r.id === rid);
        return `<div class="list-item clickable" onclick="showEntity('region', '${rid}')"><span class="title">${region?.name || rid}</span><span class="desc">${chars.length} characters</span></div>`;
    }).join('') || '<p>No characters</p>';
}

function showRegion(id) {
    const region = worldData.regions?.find(r => r.id === id);
    if (!region) return;
    const factions = worldData.factions?.filter(f => f.headquarters_region_id === id) || [];
    const characters = worldData.characters?.filter(c => c.region_id === id) || [];

    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header">
                <h2>${region.name}</h2>
                <div class="actions">
                    <span class="badge">${region.id}</span>
                    <button class="btn btn-sm btn-generate" onclick="openRegenerateModal('region', '${id}')">Regen</button>
                    <button class="btn btn-sm" onclick="editRegion('${id}')">Edit</button>
                </div>
            </div>
            <div class="card-body">
                <div class="card-section"><h3>Description</h3><p>${region.description || 'No description'}</p></div>
                <div class="card-section"><h3>Climate</h3><p>${region.climate || 'Not specified'}</p></div>
                <div class="card-section"><h3>Dominant Culture</h3><p>${region.dominant_culture || 'Not specified'}</p></div>
                <div class="card-section"><h3>Economic Base</h3><div class="tags">${region.economic_base?.map(e => `<span class="tag">${e}</span>`).join('') || 'Not specified'}</div></div>
                <div class="card-section"><h3>Current Tensions</h3>${region.current_tensions?.map(t => `<div class="list-item"><span class="title">${t}</span></div>`).join('') || '<p>None</p>'}</div>
                ${factions.length ? `<div class="card-section"><h3>Headquartered Factions (${factions.length})</h3>${factions.map(f => `<div class="list-item clickable" onclick="showEntity('faction', '${f.id}')"><div><span class="title">${f.name}</span><span class="desc">${f.motto || ''}</span></div></div>`).join('')}</div>` : ''}
                ${characters.length ? `<div class="card-section"><h3>Characters (${characters.length})</h3>${characters.map(c => `<div class="list-item clickable" onclick="showEntity('character', '${c.id}')"><div><span class="title">${c.name}</span><span class="desc">${c.role}</span></div></div>`).join('')}</div>` : ''}
            </div>
        </div>`;
}

function showFaction(id) {
    const faction = worldData.factions?.find(f => f.id === id);
    if (!faction) return;
    const hqRegion = worldData.regions?.find(r => r.id === faction.headquarters_region_id);
    const members = worldData.characters?.filter(c => c.faction_ids?.includes(id)) || [];

    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header">
                <h2>${faction.name}</h2>
                <div class="actions">
                    <span class="badge">${faction.id}</span>
                    <button class="btn btn-sm btn-generate" onclick="openRegenerateModal('faction', '${id}')">Regen</button>
                    <button class="btn btn-sm" onclick="editFaction('${id}')">Edit</button>
                </div>
            </div>
            <div class="card-body">
                ${faction.motto ? `<div class="card-section"><h3>Motto</h3><p><em>"${faction.motto}"</em></p></div>` : ''}
                <div class="card-section"><h3>Description</h3><p>${faction.description || 'No description'}</p></div>
                ${hqRegion ? `<div class="card-section"><h3>Headquarters</h3><div class="list-item clickable" onclick="showEntity('region', '${hqRegion.id}')"><span class="title">${hqRegion.name}</span></div></div>` : ''}
                <div class="card-section"><h3>Goals</h3>${faction.goals?.map(g => `<div class="list-item"><span class="title">${g}</span></div>`).join('') || '<p>None</p>'}</div>
                <div class="card-section"><h3>Methods</h3><div class="tags">${faction.methods?.map(m => `<span class="tag">${m}</span>`).join('') || 'Not specified'}</div></div>
                <div class="card-section"><h3>Values</h3><div class="tags">${faction.values?.map(v => `<span class="tag gold">${v}</span>`).join('') || 'Not specified'}</div></div>
                <div class="card-section"><h3>Resources</h3>${faction.resources?.map(r => `<div class="list-item"><span class="title">${r}</span></div>`).join('') || '<p>None</p>'}</div>
                <div class="card-section"><h3>Weaknesses</h3>${faction.weaknesses?.map(w => `<div class="list-item"><span class="title">${w}</span></div>`).join('') || '<p>None</p>'}</div>
                ${faction.relations?.length ? `<div class="card-section"><h3>Relations</h3>${faction.relations.map(r => {
                    const target = worldData.factions?.find(f => f.id === r.target_faction_id);
                    return `<div class="relation"><span class="disposition ${r.disposition}">${r.disposition}</span><span class="target" onclick="showEntity('faction', '${r.target_faction_id}')">${target?.name || r.target_faction_id}</span><span class="reason">${r.reason}</span></div>`;
                }).join('')}</div>` : ''}
                ${members.length ? `<div class="card-section"><h3>Members (${members.length})</h3>${members.map(c => `<div class="list-item clickable" onclick="showEntity('character', '${c.id}')"><div><span class="title">${c.name}</span><span class="desc">${c.role}</span></div></div>`).join('')}</div>` : ''}
            </div>
        </div>`;
}

function showCharacter(id) {
    const char = worldData.characters?.find(c => c.id === id);
    if (!char) return;
    const region = worldData.regions?.find(r => r.id === char.region_id);
    const factions = worldData.factions?.filter(f => char.faction_ids?.includes(f.id)) || [];
    const dialogs = worldData.dialog_trees?.filter(d => d.character_id === id) || [];

    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header">
                <h2>${char.name}</h2>
                <div class="actions">
                    <span class="badge">${char.id}</span>
                    <button class="btn btn-sm btn-generate" onclick="openRegenerateModal('character', '${id}')">Regen</button>
                    <button class="btn btn-sm" onclick="editCharacter('${id}')">Edit</button>
                </div>
            </div>
            <div class="card-body">
                <div class="character-header">
                    <div class="character-avatar">${char.name.charAt(0)}</div>
                    <div class="character-info">
                        <h2>${char.name}${char.title ? `, ${char.title}` : ''}</h2>
                        <div class="role">${char.role}</div>
                        <div class="meta">${char.age ? `Age ${char.age} | ` : ''}${region ? `<span style="cursor:pointer;color:var(--accent-gold)" onclick="showEntity('region','${region.id}')">${region.name}</span>` : char.region_id || 'Unknown'}</div>
                    </div>
                </div>
                ${factions.length ? `<div class="card-section"><h3>Affiliations</h3><div class="tags">${factions.map(f => `<span class="tag gold" style="cursor:pointer" onclick="showEntity('faction','${f.id}')">${f.name}</span>`).join('')}</div></div>` : ''}
                <div class="card-section"><h3>Personality Traits</h3><div class="tags">${char.personality_traits?.map(t => `<span class="tag">${t}</span>`).join('') || 'Not specified'}</div></div>
                <div class="card-section"><h3>Speech Patterns</h3><div class="tags">${char.speech_patterns?.map(s => `<span class="tag">${s}</span>`).join('') || 'Not specified'}</div></div>
                <div class="card-section"><h3>Knowledge Domains</h3><div class="tags">${char.knowledge_domains?.map(k => `<span class="tag gold">${k}</span>`).join('') || 'Not specified'}</div></div>
                ${char.background ? `
                    <div class="card-section"><h3>Background</h3>
                        ${char.background.formative_events?.length ? `<p style="margin-bottom:10px"><strong>Formative Events:</strong></p>${char.background.formative_events.map(e => `<div class="list-item"><span class="title">${e}</span></div>`).join('')}` : ''}
                        ${char.background.skills_learned?.length ? `<div style="margin-top:15px"><h3>Skills</h3><div class="tags">${char.background.skills_learned.map(s => `<span class="tag">${s}</span>`).join('')}</div></div>` : ''}
                        ${char.background.secrets?.length ? `<div style="margin-top:15px"><h3 style="color:var(--danger)">Secrets</h3>${char.background.secrets.map(s => `<div class="list-item" style="border-left:2px solid var(--danger)"><span class="title">${s}</span></div>`).join('')}</div>` : ''}
                    </div>` : ''}
                ${dialogs.length ? `<div class="card-section"><h3>Dialog Trees (${dialogs.length})</h3>${dialogs.map(d => `<div class="list-item clickable" onclick="showEntity('dialog','${d.id}')"><span class="title">Context: ${d.context}</span></div>`).join('')}</div>` : ''}
            </div>
        </div>`;
}

function showDialog(id) {
    const dialog = worldData.dialog_trees?.find(d => d.id === id);
    if (!dialog) return;
    const char = worldData.characters?.find(c => c.id === dialog.character_id);

    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header">
                <h2>Dialog: ${char?.name || dialog.character_id}</h2>
                <div class="actions">
                    <span class="badge">${dialog.context}</span>
                    <button class="btn btn-sm btn-generate" onclick="openRegenerateModal('dialog', '${id}')">Regen</button>
                    <button class="btn btn-sm" onclick="editDialog('${id}')">Edit</button>
                </div>
            </div>
            <div class="card-body">
                <div class="dialog-tree">${renderDialogNode(dialog.root, char?.name || 'NPC')}</div>
            </div>
        </div>`;
}

function renderDialogNode(node, npcName, isNested = false) {
    const speakerName = node.speaker === 'npc' ? npcName : 'Player';
    const bubbleClass = node.speaker === 'npc' ? 'npc' : 'player';
    return `
        <div class="dialog-node ${isNested ? 'nested' : ''}">
            <div class="dialog-bubble ${bubbleClass}">
                <div class="dialog-speaker">${speakerName}</div>
                <div class="dialog-text">${escapeHtml(node.text)}</div>
                ${node.emotion ? `<div class="dialog-emotion">[${node.emotion}]</div>` : ''}
                ${(node.conditions?.length || node.effects?.length) ? `<div class="dialog-meta">
                    ${node.conditions?.map(c => `<span class="dialog-condition">${c.condition_type}: ${c.key} ${c.operator} ${c.value}</span>`).join('') || ''}
                    ${node.effects?.map(e => `<span class="dialog-effect">${e.effect_type}: ${e.target}</span>`).join('') || ''}
                </div>` : ''}
            </div>
            ${node.children?.length ? node.children.map(child => renderDialogNode(child, npcName, true)).join('') : ''}
        </div>`;
}

function showFacts() {
    const facts = worldData.canonical_facts || [];
    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header"><h2>Canonical Facts</h2><span class="badge">${facts.length} facts</span></div>
            <div class="card-body">
                <table class="facts-table" style="width:100%;border-collapse:collapse;">
                    <thead><tr><th style="padding:10px;text-align:left;border-bottom:1px solid var(--border-color);background:var(--bg-card);color:var(--text-muted);font-size:0.7rem">Category</th><th style="padding:10px;text-align:left;border-bottom:1px solid var(--border-color);background:var(--bg-card);color:var(--text-muted);font-size:0.7rem">Subject</th><th style="padding:10px;text-align:left;border-bottom:1px solid var(--border-color);background:var(--bg-card);color:var(--text-muted);font-size:0.7rem">Predicate</th><th style="padding:10px;text-align:left;border-bottom:1px solid var(--border-color);background:var(--bg-card);color:var(--text-muted);font-size:0.7rem">Value</th></tr></thead>
                    <tbody>${facts.slice(0, 100).map(f => `<tr><td style="padding:10px;border-bottom:1px solid var(--border-color);color:var(--accent-gold)">${f.category}</td><td style="padding:10px;border-bottom:1px solid var(--border-color)">${f.subject_id}</td><td style="padding:10px;border-bottom:1px solid var(--border-color)">${f.predicate}</td><td style="padding:10px;border-bottom:1px solid var(--border-color)">${truncate(f.object_value, 50)}</td></tr>`).join('')}</tbody>
                </table>
                ${facts.length > 100 ? `<p style="margin-top:15px;color:var(--text-muted)">Showing first 100 of ${facts.length}</p>` : ''}
            </div>
        </div>`;
}

// ============================================================================
// Edit Forms
// ============================================================================

function editWorld() {
    const w = worldData.world;
    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header"><h2>Edit World</h2><div class="actions">
                <button class="btn btn-sm" onclick="showOverview()">Cancel</button>
                <button class="btn btn-sm btn-success" onclick="saveWorld()">Save</button>
            </div></div>
            <div class="card-body">
                <div class="form-row">
                    <div class="form-group"><label>Name</label><input type="text" class="form-control" id="edit-name" value="${escapeHtml(w.name || '')}"></div>
                    <div class="form-group"><label>ID</label><input type="text" class="form-control" value="${escapeHtml(w.id || '')}" readonly></div>
                </div>
                <div class="form-group"><label>Tagline</label><input type="text" class="form-control" id="edit-tagline" value="${escapeHtml(w.tagline || '')}"></div>
                <div class="form-group"><label>Magic System</label><textarea class="form-control" id="edit-magic">${escapeHtml(w.magic_system || '')}</textarea></div>
                <div class="form-group"><label>Technology Level</label><input type="text" class="form-control" id="edit-tech" value="${escapeHtml(w.technology_level || '')}"></div>
                <div class="form-group"><label>Tone</label>${renderArrayEditor('edit-tone', w.tone || [])}</div>
                <div class="form-group"><label>Core Conflicts</label>${renderArrayEditor('edit-conflicts', w.core_conflicts || [], true)}</div>
                <div class="form-group"><label>Taboos</label>${renderArrayEditor('edit-taboos', w.taboos || [])}</div>
            </div>
        </div>`;
}

function saveWorld() {
    worldData.world.name = document.getElementById('edit-name').value;
    worldData.world.tagline = document.getElementById('edit-tagline').value;
    worldData.world.magic_system = document.getElementById('edit-magic').value;
    worldData.world.technology_level = document.getElementById('edit-tech').value;
    worldData.world.tone = getArrayValues('edit-tone');
    worldData.world.core_conflicts = getArrayValues('edit-conflicts');
    worldData.world.taboos = getArrayValues('edit-taboos');
    document.getElementById('world-name').textContent = worldData.world.name;
    document.getElementById('world-tagline').textContent = worldData.world.tagline;
    markUnsaved();
    showOverview();
}

function editRegion(id) {
    const region = worldData.regions?.find(r => r.id === id);
    if (!region) return;
    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header"><h2>Edit Region: ${region.name}</h2><div class="actions">
                <button class="btn btn-sm" onclick="showRegion('${id}')">Cancel</button>
                <button class="btn btn-sm btn-success" onclick="saveRegion('${id}')">Save</button>
            </div></div>
            <div class="card-body">
                <div class="form-row">
                    <div class="form-group"><label>Name</label><input type="text" class="form-control" id="edit-name" value="${escapeHtml(region.name || '')}"></div>
                    <div class="form-group"><label>ID</label><input type="text" class="form-control" value="${escapeHtml(region.id)}" readonly></div>
                </div>
                <div class="form-group"><label>Description</label><textarea class="form-control" id="edit-description" style="min-height:150px">${escapeHtml(region.description || '')}</textarea></div>
                <div class="form-row">
                    <div class="form-group"><label>Climate</label><input type="text" class="form-control" id="edit-climate" value="${escapeHtml(region.climate || '')}"></div>
                    <div class="form-group"><label>Dominant Culture</label><input type="text" class="form-control" id="edit-culture" value="${escapeHtml(region.dominant_culture || '')}"></div>
                </div>
                <div class="form-group"><label>Economic Base</label>${renderArrayEditor('edit-economic', region.economic_base || [])}</div>
                <div class="form-group"><label>Current Tensions</label>${renderArrayEditor('edit-tensions', region.current_tensions || [], true)}</div>
            </div>
        </div>`;
}

function saveRegion(id) {
    const region = worldData.regions?.find(r => r.id === id);
    if (!region) return;
    region.name = document.getElementById('edit-name').value;
    region.description = document.getElementById('edit-description').value;
    region.climate = document.getElementById('edit-climate').value;
    region.dominant_culture = document.getElementById('edit-culture').value;
    region.economic_base = getArrayValues('edit-economic');
    region.current_tensions = getArrayValues('edit-tensions');
    markUnsaved();
    buildNavigation();
    showRegion(id);
}

function editFaction(id) {
    const faction = worldData.factions?.find(f => f.id === id);
    if (!faction) return;
    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header"><h2>Edit Faction: ${faction.name}</h2><div class="actions">
                <button class="btn btn-sm" onclick="showFaction('${id}')">Cancel</button>
                <button class="btn btn-sm btn-success" onclick="saveFaction('${id}')">Save</button>
            </div></div>
            <div class="card-body">
                <div class="form-row">
                    <div class="form-group"><label>Name</label><input type="text" class="form-control" id="edit-name" value="${escapeHtml(faction.name || '')}"></div>
                    <div class="form-group"><label>Motto</label><input type="text" class="form-control" id="edit-motto" value="${escapeHtml(faction.motto || '')}"></div>
                </div>
                <div class="form-group"><label>Headquarters</label><select class="form-control" id="edit-hq">
                    <option value="">None</option>
                    ${worldData.regions?.map(r => `<option value="${r.id}" ${r.id === faction.headquarters_region_id ? 'selected' : ''}>${r.name}</option>`).join('')}
                </select></div>
                <div class="form-group"><label>Description</label><textarea class="form-control" id="edit-description" style="min-height:150px">${escapeHtml(faction.description || '')}</textarea></div>
                <div class="form-group"><label>Goals</label>${renderArrayEditor('edit-goals', faction.goals || [], true)}</div>
                <div class="form-group"><label>Methods</label>${renderArrayEditor('edit-methods', faction.methods || [], true)}</div>
                <div class="form-group"><label>Values</label>${renderArrayEditor('edit-values', faction.values || [])}</div>
                <div class="form-group"><label>Resources</label>${renderArrayEditor('edit-resources', faction.resources || [], true)}</div>
                <div class="form-group"><label>Weaknesses</label>${renderArrayEditor('edit-weaknesses', faction.weaknesses || [], true)}</div>
                <div class="form-group"><label>Relations</label>${renderRelationsEditor('edit-relations', faction.relations || [], faction.id)}</div>
            </div>
        </div>`;
}

function saveFaction(id) {
    const faction = worldData.factions?.find(f => f.id === id);
    if (!faction) return;
    faction.name = document.getElementById('edit-name').value;
    faction.motto = document.getElementById('edit-motto').value;
    faction.headquarters_region_id = document.getElementById('edit-hq').value || null;
    faction.description = document.getElementById('edit-description').value;
    faction.goals = getArrayValues('edit-goals');
    faction.methods = getArrayValues('edit-methods');
    faction.values = getArrayValues('edit-values');
    faction.resources = getArrayValues('edit-resources');
    faction.weaknesses = getArrayValues('edit-weaknesses');
    faction.relations = getRelationsValues('edit-relations');
    markUnsaved();
    buildNavigation();
    showFaction(id);
}

function editCharacter(id) {
    const char = worldData.characters?.find(c => c.id === id);
    if (!char) return;
    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header"><h2>Edit Character: ${char.name}</h2><div class="actions">
                <button class="btn btn-sm" onclick="showCharacter('${id}')">Cancel</button>
                <button class="btn btn-sm btn-success" onclick="saveCharacter('${id}')">Save</button>
            </div></div>
            <div class="card-body">
                <div class="form-row">
                    <div class="form-group"><label>Name</label><input type="text" class="form-control" id="edit-name" value="${escapeHtml(char.name || '')}"></div>
                    <div class="form-group"><label>Title</label><input type="text" class="form-control" id="edit-title" value="${escapeHtml(char.title || '')}"></div>
                </div>
                <div class="form-row">
                    <div class="form-group"><label>Age</label><input type="number" class="form-control" id="edit-age" value="${char.age || ''}"></div>
                    <div class="form-group"><label>Role</label><input type="text" class="form-control" id="edit-role" value="${escapeHtml(char.role || '')}"></div>
                </div>
                <div class="form-row">
                    <div class="form-group"><label>Region</label><select class="form-control" id="edit-region">
                        <option value="">None</option>
                        ${worldData.regions?.map(r => `<option value="${r.id}" ${r.id === char.region_id ? 'selected' : ''}>${r.name}</option>`).join('')}
                    </select></div>
                    <div class="form-group"><label>Factions</label><select class="form-control" id="edit-factions" multiple style="height:80px">
                        ${worldData.factions?.map(f => `<option value="${f.id}" ${char.faction_ids?.includes(f.id) ? 'selected' : ''}>${f.name}</option>`).join('')}
                    </select></div>
                </div>
                <div class="form-group"><label>Personality Traits</label>${renderArrayEditor('edit-personality', char.personality_traits || [])}</div>
                <div class="form-group"><label>Speech Patterns</label>${renderArrayEditor('edit-speech', char.speech_patterns || [])}</div>
                <div class="form-group"><label>Knowledge Domains</label>${renderArrayEditor('edit-knowledge', char.knowledge_domains || [])}</div>
                <div class="card-section" style="margin-top:20px"><h3>Background</h3>
                    <div class="form-group"><label>Birthplace</label><select class="form-control" id="edit-birthplace">
                        <option value="">Unknown</option>
                        ${worldData.regions?.map(r => `<option value="${r.id}" ${r.id === char.background?.birthplace_region_id ? 'selected' : ''}>${r.name}</option>`).join('')}
                    </select></div>
                    <div class="form-group"><label>Formative Events</label>${renderArrayEditor('edit-events', char.background?.formative_events || [], true)}</div>
                    <div class="form-group"><label>Skills</label>${renderArrayEditor('edit-skills', char.background?.skills_learned || [])}</div>
                    <div class="form-group"><label>Secrets</label>${renderArrayEditor('edit-secrets', char.background?.secrets || [], true)}</div>
                </div>
            </div>
        </div>`;
}

function saveCharacter(id) {
    const char = worldData.characters?.find(c => c.id === id);
    if (!char) return;
    char.name = document.getElementById('edit-name').value;
    char.title = document.getElementById('edit-title').value || null;
    char.age = parseInt(document.getElementById('edit-age').value) || null;
    char.role = document.getElementById('edit-role').value;
    char.region_id = document.getElementById('edit-region').value;
    char.faction_ids = Array.from(document.getElementById('edit-factions').selectedOptions).map(o => o.value);
    char.personality_traits = getArrayValues('edit-personality');
    char.speech_patterns = getArrayValues('edit-speech');
    char.knowledge_domains = getArrayValues('edit-knowledge');
    if (!char.background) char.background = {};
    char.background.birthplace_region_id = document.getElementById('edit-birthplace').value || null;
    char.background.formative_events = getArrayValues('edit-events');
    char.background.skills_learned = getArrayValues('edit-skills');
    char.background.secrets = getArrayValues('edit-secrets');
    markUnsaved();
    buildNavigation();
    showCharacter(id);
}

function editDialog(id) {
    const dialog = worldData.dialog_trees?.find(d => d.id === id);
    if (!dialog) return;
    const char = worldData.characters?.find(c => c.id === dialog.character_id);
    document.getElementById('content').innerHTML = `
        <div class="card">
            <div class="card-header"><h2>Edit Dialog: ${char?.name || dialog.character_id}</h2><div class="actions">
                <button class="btn btn-sm" onclick="showDialog('${id}')">Cancel</button>
                <button class="btn btn-sm btn-success" onclick="saveDialog('${id}')">Save</button>
            </div></div>
            <div class="card-body">
                <div class="form-row">
                    <div class="form-group"><label>Character</label><select class="form-control" id="edit-character">
                        ${worldData.characters?.map(c => `<option value="${c.id}" ${c.id === dialog.character_id ? 'selected' : ''}>${c.name}</option>`).join('')}
                    </select></div>
                    <div class="form-group"><label>Context</label><input type="text" class="form-control" id="edit-context" value="${escapeHtml(dialog.context)}"></div>
                </div>
                <div class="form-group"><label>Dialog Tree (JSON)</label><textarea class="form-control" id="edit-tree" style="min-height:400px;font-family:monospace;font-size:0.8rem">${JSON.stringify(dialog.root, null, 2)}</textarea></div>
            </div>
        </div>`;
}

function saveDialog(id) {
    const dialog = worldData.dialog_trees?.find(d => d.id === id);
    if (!dialog) return;
    dialog.character_id = document.getElementById('edit-character').value;
    dialog.context = document.getElementById('edit-context').value;
    try {
        dialog.root = JSON.parse(document.getElementById('edit-tree').value);
    } catch (e) {
        alert('Invalid JSON: ' + e.message);
        return;
    }
    dialog.id = `dialog_${dialog.character_id}_${dialog.context}`;
    markUnsaved();
    buildNavigation();
    showDialog(dialog.id);
}

// ============================================================================
// Helpers
// ============================================================================

function renderArrayEditor(id, values, multiline = false) {
    const tag = multiline ? 'textarea' : 'input';
    return `<div class="array-editor" id="${id}">
        ${values.map(v => `<div class="array-item"><${tag} ${tag === 'input' ? 'type="text"' : ''} class="form-control" value="${escapeHtml(v)}">${tag === 'textarea' ? escapeHtml(v) : ''}</${tag}><button class="btn-remove" onclick="this.parentElement.remove()">×</button></div>`).join('')}
        <button class="btn-add-item" onclick="addArrayItem('${id}', ${multiline})">+ Add</button>
    </div>`;
}

function addArrayItem(editorId, multiline = false) {
    const editor = document.getElementById(editorId);
    const addBtn = editor.querySelector('.btn-add-item');
    const tag = multiline ? 'textarea' : 'input';
    const item = document.createElement('div');
    item.className = 'array-item';
    item.innerHTML = `<${tag} ${tag === 'input' ? 'type="text"' : ''} class="form-control" placeholder="Enter value..."></${tag}><button class="btn-remove" onclick="this.parentElement.remove()">×</button>`;
    editor.insertBefore(item, addBtn);
}

function getArrayValues(editorId) {
    const editor = document.getElementById(editorId);
    return Array.from(editor.querySelectorAll('.array-item input, .array-item textarea')).map(i => i.value).filter(v => v.trim());
}

function renderRelationsEditor(id, relations, excludeId) {
    const others = worldData.factions?.filter(f => f.id !== excludeId) || [];
    return `<div class="array-editor" id="${id}">
        ${relations.map(r => `<div class="relation-editor"><div class="relation-row">
            <select class="form-control" data-field="target">${others.map(f => `<option value="${f.id}" ${f.id === r.target_faction_id ? 'selected' : ''}>${f.name}</option>`).join('')}</select>
            <select class="form-control" data-field="disposition">
                <option value="hostile" ${r.disposition === 'hostile' ? 'selected' : ''}>Hostile</option>
                <option value="unfriendly" ${r.disposition === 'unfriendly' ? 'selected' : ''}>Unfriendly</option>
                <option value="neutral" ${r.disposition === 'neutral' ? 'selected' : ''}>Neutral</option>
                <option value="friendly" ${r.disposition === 'friendly' ? 'selected' : ''}>Friendly</option>
                <option value="allied" ${r.disposition === 'allied' ? 'selected' : ''}>Allied</option>
            </select>
            <input type="text" class="form-control" data-field="reason" value="${escapeHtml(r.reason || '')}" placeholder="Reason...">
            <button class="btn-remove" onclick="this.parentElement.parentElement.remove()">×</button>
        </div></div>`).join('')}
        <button class="btn-add-item" onclick="addRelationItem('${id}', '${excludeId}')">+ Add Relation</button>
    </div>`;
}

function addRelationItem(editorId, excludeId) {
    const editor = document.getElementById(editorId);
    const addBtn = editor.querySelector('.btn-add-item');
    const others = worldData.factions?.filter(f => f.id !== excludeId) || [];
    const item = document.createElement('div');
    item.className = 'relation-editor';
    item.innerHTML = `<div class="relation-row">
        <select class="form-control" data-field="target">${others.map(f => `<option value="${f.id}">${f.name}</option>`).join('')}</select>
        <select class="form-control" data-field="disposition"><option value="neutral">Neutral</option><option value="hostile">Hostile</option><option value="unfriendly">Unfriendly</option><option value="friendly">Friendly</option><option value="allied">Allied</option></select>
        <input type="text" class="form-control" data-field="reason" placeholder="Reason...">
        <button class="btn-remove" onclick="this.parentElement.parentElement.remove()">×</button>
    </div>`;
    editor.insertBefore(item, addBtn);
}

function getRelationsValues(editorId) {
    return Array.from(document.getElementById(editorId).querySelectorAll('.relation-editor')).map(re => ({
        target_faction_id: re.querySelector('[data-field="target"]').value,
        disposition: re.querySelector('[data-field="disposition"]').value,
        reason: re.querySelector('[data-field="reason"]').value
    }));
}

function truncate(str, len) {
    if (!str) return '';
    return str.length > len ? str.substring(0, len) + '...' : str;
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ============================================================================
// File Operations
// ============================================================================

function saveToFile() {
    if (!worldData) return;
    worldData._generation_status = {
        world_complete: !!worldData.world,
        regions_complete: worldData.regions?.length || 0,
        factions_complete: worldData.factions?.length || 0,
        characters_complete: worldData.characters?.length || 0,
        dialogs_complete: worldData.dialog_trees?.length || 0
    };
    const blob = new Blob([JSON.stringify(worldData, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'generated_world.json';
    a.click();
    URL.revokeObjectURL(a.href);
    markSaved();
}

function showSettings() {
    if (typeof openSettingsModal === 'function') {
        openSettingsModal();
    } else {
        alert('LLM module not loaded');
    }
}

window.addEventListener('beforeunload', (e) => {
    if (hasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = '';
    }
});

// Auto-load
(async function() {
    try {
        const response = await fetch('../generated_world.json');
        if (response.ok) {
            worldData = await response.json();
            initializeViewer();
            document.getElementById('save-btn').style.display = 'inline-block';
        }
    } catch (e) {}
})();
