"""
World Generation Pipeline

Architecture:
- Pydantic models define the schema at each layer
- Instructor handles structured extraction from llama.cpp
- SQLite (or DuckDB) maintains canonical world state for validation
- Each generation step registers facts that constrain future generation
"""

from __future__ import annotations
from dataclasses import dataclass, field
from typing import Optional, Callable, Any, Literal
from pydantic import BaseModel, Field, model_validator
from enum import Enum
import instructor
from openai import OpenAI
import hashlib
import json
from pathlib import Path
from config_loader import WorldConfig, ConfigError


# SCHEMA LAYER: Pydantic Models for Each Generation Tier
class Disposition(str, Enum):
    HOSTILE = "hostile"
    UNFRIENDLY = "unfriendly"
    NEUTRAL = "neutral"
    FRIENDLY = "friendly"
    ALLIED = "allied"


class FactionRelation(BaseModel):
    """Relationship between two factions - registered as canonical fact."""
    target_faction_id: str
    disposition: Disposition
    reason: str = Field(description="Brief explanation for this relationship")
    

# SKELETON MODELS: For outline-first generation
class RegionSkeleton(BaseModel):
    """Brief outline of a region for batch generation."""
    name: str = Field(description="Unique region name")
    concept: str = Field(description="One sentence describing what makes this region distinct")

class RegionSkeletonList(BaseModel):
    """List of region outlines generated together for variety."""
    regions: list[RegionSkeleton]

class FactionSkeleton(BaseModel):
    """Brief outline of a faction for batch generation."""
    name: str = Field(description="Unique faction name")
    role: str = Field(description="One word: guild, militia, order, syndicate, cult, house, etc.")
    concept: str = Field(description="One sentence describing their purpose and niche")

class FactionSkeletonList(BaseModel):
    """List of faction outlines generated together for variety."""
    factions: list[FactionSkeleton]

class CharacterSkeleton(BaseModel):
    """Brief outline of a character for batch generation."""
    name: str = Field(description="Full name - must be unique")
    role: str = Field(description="Their job/function: blacksmith, innkeeper, guard, etc.")
    hook: str = Field(description="One sentence making them memorable")

class CharacterSkeletonList(BaseModel):
    """List of character outlines generated together for variety."""
    characters: list[CharacterSkeleton]


# FULL MODELS
class WorldConcept(BaseModel):
    """Top-level world definition - the root of all generation."""
    id: str = Field(description="Unique identifier: world_{slug}")
    name: str
    tagline: str = Field(description="One sentence elevator pitch")
    tone: list[str] = Field(description="3-5 tone keywords: dark, hopeful, gritty, etc.")
    core_conflicts: list[str] = Field(description="2-4 central tensions driving the world")
    magic_system: Optional[str] = Field(description="Brief rules for magic/supernatural if present")
    technology_level: str
    taboos: list[str] = Field(description="Things that do NOT exist in this world")
    

class Region(BaseModel):
    """A major geographic/political area containing multiple locations."""
    id: str = Field(description="Unique identifier: region_{slug}")
    world_id: str
    name: str
    description: str
    climate: str
    dominant_culture: str
    economic_base: list[str] = Field(description="What this region produces/trades")
    current_tensions: list[str] = Field(description="Active conflicts or problems")
    faction_ids: list[str] = Field(default_factory=list, description="Factions with presence here")
    

class Faction(BaseModel):
    """An organization, nation, guild, or group with agency."""
    id: str = Field(description="Unique identifier: faction_{slug}")
    name: str
    motto: Optional[str]
    description: str
    goals: list[str] = Field(description="What this faction is actively trying to achieve")
    methods: list[str] = Field(description="How they pursue their goals")
    values: list[str] = Field(description="Core beliefs and principles")
    resources: list[str] = Field(description="What they control: armies, money, magic, information")
    weaknesses: list[str]
    headquarters_region_id: Optional[str]
    relations: list[FactionRelation] = Field(default_factory=list)
    

class CharacterBackground(BaseModel):
    """Structured backstory for consistency checking."""
    birthplace_region_id: Optional[str]
    formative_events: list[str]
    skills_learned: list[str]
    secrets: list[str] = Field(description="Things the character hides")
    

class Character(BaseModel):
    """An NPC with dialog potential."""
    id: str = Field(description="Unique identifier: char_{slug}")
    name: str
    title: Optional[str]
    age: Optional[int]
    faction_ids: list[str] = Field(description="Factions this character belongs to")
    region_id: str = Field(description="Where this character is primarily located")
    role: str = Field(description="Their function: merchant, guard, quest_giver, etc.")
    personality_traits: list[str] = Field(min_length=2, max_length=5)
    speech_patterns: list[str] = Field(description="How they talk: formal, uses_slang, stutters, etc.")
    knowledge_domains: list[str] = Field(description="Topics they can speak authoritatively about")
    background: CharacterBackground
    

class Relationship(BaseModel):
    """Directional relationship between two characters."""
    id: str
    source_character_id: str
    target_character_id: str
    relationship_type: str = Field(description="friend, rival, mentor, employee, sibling, etc.")
    sentiment: int = Field(ge=-100, le=100, description="How source feels about target")
    history: str = Field(description="Brief shared history")
    secrets: list[str] = Field(description="Things source knows about target")


# DIALOG TREE SCHEMAS
class DialogCondition(BaseModel):
    """A condition that must be met for a dialog option to appear."""
    condition_type: Literal["quest_state", "faction_reputation", "item_possessed", 
                            "character_met", "stat_check", "time_of_day", "custom"]
    key: str = Field(description="The specific thing being checked")
    operator: Literal["eq", "neq", "gt", "lt", "gte", "lte", "contains"]
    value: Any
    

class DialogEffect(BaseModel):
    """A side effect triggered by selecting a dialog option."""
    effect_type: Literal["reputation_change", "item_give", "item_take", "quest_update",
                         "unlock_dialog", "trigger_combat", "teleport", "custom"]
    target: str
    value: Any
    

class DialogNode(BaseModel):
    """A single node in a dialog tree."""
    id: str
    speaker: Literal["npc", "player"]
    text: str
    emotion: Optional[str] = Field(description="Emotional tone: angry, sad, mysterious, etc.")
    conditions: list[DialogCondition] = Field(default_factory=list)
    effects: list[DialogEffect] = Field(default_factory=list)
    children: list[DialogNode] = Field(default_factory=list)
    
    
class DialogTree(BaseModel):
    """Complete dialog tree for a character in a specific context."""
    id: str
    character_id: str
    context: str = Field(description="When this dialog triggers: on_interact, quest_stage_3, etc.")
    root: DialogNode
    
    @model_validator(mode='after')
    def validate_tree_structure(self) -> 'DialogTree':
        """Ensure all node IDs are unique within the tree."""
        seen_ids = set()
        def check_node(node: DialogNode):
            if node.id in seen_ids:
                raise ValueError(f"Duplicate node ID: {node.id}")
            seen_ids.add(node.id)
            for child in node.children:
                check_node(child)
        check_node(self.root)
        return self


# CANONICAL FACT REGISTRY
@dataclass
class CanonicalFact:
    """A single verified fact about the world."""
    fact_id: str
    category: str  # character, faction, region, relationship, world_rule
    subject_id: str
    predicate: str
    object_value: str
    source_generation_id: str  # Which generation step created this
    

class WorldDatabase:
    """
    Central repository of canonical facts.
    All generation must be validated against this.
    """
    
    def __init__(self, db_path: str = ":memory:"):
        import sqlite3
        self.conn = sqlite3.connect(db_path)
        self._init_schema()
        
    def _init_schema(self):
        self.conn.executescript("""
            CREATE TABLE IF NOT EXISTS facts (
                fact_id TEXT PRIMARY KEY,
                category TEXT NOT NULL,
                subject_id TEXT NOT NULL,
                predicate TEXT NOT NULL,
                object_value TEXT NOT NULL,
                source_generation_id TEXT NOT NULL
            );
            
            CREATE INDEX IF NOT EXISTS idx_subject ON facts(subject_id);
            CREATE INDEX IF NOT EXISTS idx_category ON facts(category);
            CREATE INDEX IF NOT EXISTS idx_predicate ON facts(predicate);
            
            CREATE TABLE IF NOT EXISTS entities (
                entity_id TEXT PRIMARY KEY,
                entity_type TEXT NOT NULL,
                data_json TEXT NOT NULL
            );
        """)
        
    def register_entity(self, entity_type: str, entity: BaseModel, generation_id: str):
        """Register an entity and extract canonical facts from it."""
        entity_dict = entity.model_dump()
        entity_id = entity_dict.get('id', hashlib.md5(json.dumps(entity_dict).encode()).hexdigest())
        
        # Store full entity
        self.conn.execute(
            "INSERT OR REPLACE INTO entities VALUES (?, ?, ?)",
            (entity_id, entity_type, json.dumps(entity_dict))
        )
        
        # Extract facts based on entity type
        self._extract_facts(entity_type, entity_id, entity_dict, generation_id)
        self.conn.commit()
        
    def _extract_facts(self, entity_type: str, entity_id: str, data: dict, gen_id: str):
        """Extract canonical facts from entity data."""
        # Simple flat fields become facts
        for key, value in data.items():
            if isinstance(value, (str, int, float, bool)) and value is not None:
                fact_id = f"{entity_id}:{key}"
                self.conn.execute(
                    "INSERT OR REPLACE INTO facts VALUES (?, ?, ?, ?, ?, ?)",
                    (fact_id, entity_type, entity_id, key, str(value), gen_id)
                )
            elif isinstance(value, list) and all(isinstance(v, str) for v in value):
                # List of strings becomes multiple facts
                for i, v in enumerate(value):
                    fact_id = f"{entity_id}:{key}:{i}"
                    self.conn.execute(
                        "INSERT OR REPLACE INTO facts VALUES (?, ?, ?, ?, ?, ?)",
                        (fact_id, entity_type, entity_id, f"{key}[]", v, gen_id)
                    )
                    
    def query_facts(self, subject_id: Optional[str] = None, 
                    predicate: Optional[str] = None,
                    category: Optional[str] = None) -> list[CanonicalFact]:
        """Query facts with optional filters."""
        query = "SELECT * FROM facts WHERE 1=1"
        params = []
        
        if subject_id:
            query += " AND subject_id = ?"
            params.append(subject_id)
        if predicate:
            query += " AND predicate = ?"
            params.append(predicate)
        if category:
            query += " AND category = ?"
            params.append(category)
            
        rows = self.conn.execute(query, params).fetchall()
        return [CanonicalFact(*row) for row in rows]
    
    def get_entity(self, entity_id: str) -> Optional[dict]:
        """Retrieve full entity data."""
        row = self.conn.execute(
            "SELECT data_json FROM entities WHERE entity_id = ?", 
            (entity_id,)
        ).fetchone()
        return json.loads(row[0]) if row else None
    
    def get_entities_by_type(self, entity_type: str) -> list[dict]:
        """Get all entities of a given type."""
        rows = self.conn.execute(
            "SELECT data_json FROM entities WHERE entity_type = ?",
            (entity_type,)
        ).fetchall()
        return [json.loads(row[0]) for row in rows]
    
    def build_context_for_entity(self, entity_id: str, max_facts: int = 50) -> str:
        """
        Build a compressed context string containing relevant facts
        for generating content related to this entity.
        """
        facts = self.query_facts(subject_id=entity_id)
        
        # Also get related entities
        entity = self.get_entity(entity_id)
        if entity:
            # Pull in faction facts if character
            for fid in entity.get('faction_ids', []):
                facts.extend(self.query_facts(subject_id=fid)[:10])
            # Pull in region facts
            if rid := entity.get('region_id'):
                facts.extend(self.query_facts(subject_id=rid)[:10])
                
        # Deduplicate and limit
        seen = set()
        unique_facts = []
        for f in facts:
            if f.fact_id not in seen:
                seen.add(f.fact_id)
                unique_facts.append(f)
                
        unique_facts = unique_facts[:max_facts]
        
        # Format as context
        lines = []
        for f in unique_facts:
            lines.append(f"- {f.subject_id}.{f.predicate} = {f.object_value}")
        return "\n".join(lines)


# GENERATION ENGINE
@dataclass
class GenerationContext:
    """Context passed through recursive generation."""
    world_db: WorldDatabase
    create_fn: Any  # instructor-patched create function
    generation_id: str
    depth: int = 0
    max_depth: int = 10
    parent_chain: list[str] = field(default_factory=list)
    

class GenerationEngine:
    """
    Orchestrates recursive world generation.
    """

    def __init__(self, base_url: str = "http://localhost:8080/v1", api_key: str = "not-needed"):
        # Connect to llama-server's OpenAI-compatible API
        client = OpenAI(base_url=base_url, api_key=api_key)
        # Patch with instructor for structured output
        self.client = instructor.from_openai(client, mode=instructor.Mode.JSON)
        self.world_db = WorldDatabase()
        
    def generate(self, 
                 response_model: type[BaseModel],
                 system_prompt: str,
                 user_prompt: str,
                 context: GenerationContext,
                 max_retries: int = 3) -> BaseModel:
        """Generate a structured entity with retries."""
        
        # Build context from world database
        world_context = self._build_generation_context(context)
        
        full_system = f"""{system_prompt}

=== CANONICAL WORLD FACTS ===
The following facts are ESTABLISHED and MUST NOT be contradicted:
{world_context}

=== GENERATION RULES ===
- All IDs must be unique and follow the pattern: {{type}}_{{lowercase_slug}}
- Do not reference entities that don't exist in the canonical facts
- Maintain consistency with established tone, conflicts, and relationships

=== CRITICAL OUTPUT REQUIREMENT ===
You MUST respond with ONLY valid JSON. No markdown, no prose, no explanations.
Your entire response must be a single JSON object that can be parsed directly.
"""
        
        for attempt in range(max_retries):
            try:
                result = self.client.chat.completions.create(
                    model="local-model",  # llama-server ignores this, uses loaded model
                    messages=[
                        {"role": "system", "content": full_system},
                        {"role": "user", "content": user_prompt}
                    ],
                    response_model=response_model,
                    max_tokens=4096,
                    temperature=0.7 + (attempt * 0.1)  # Increase temp on retries
                )
                
                # Validate against world database
                validation_errors = self._validate_entity(result, context)
                if validation_errors:
                    raise ValueError(f"Validation failed: {validation_errors}")
                    
                return result
                
            except Exception as e:
                if attempt == max_retries - 1:
                    raise
                print(f"Generation attempt {attempt + 1} failed: {e}, retrying...")
                
    def _build_generation_context(self, context: GenerationContext) -> str:
        """Build relevant context from world database."""
        lines = []
        
        # Always include world concept
        worlds = self.world_db.get_entities_by_type('world')
        if worlds:
            w = worlds[0]
            lines.append(f"WORLD: {w['name']} - {w['tagline']}")
            lines.append(f"TONE: {', '.join(w['tone'])}")
            lines.append(f"TABOOS (do not include): {', '.join(w['taboos'])}")
            
        # Include parent chain context
        for parent_id in context.parent_chain[-3:]:  # Last 3 ancestors
            ctx = self.world_db.build_context_for_entity(parent_id)
            if ctx:
                lines.append(f"\n=== {parent_id} ===\n{ctx}")
                
        return "\n".join(lines)
    
    def _validate_entity(self, entity: BaseModel, context: GenerationContext,
                         lenient_fields: list[str] = None) -> list[str]:
        """
        Validate generated entity against canonical facts.
        Returns list of validation errors (empty if valid).

        lenient_fields: list of field names where invalid references are cleaned up
                        rather than causing validation failure (e.g., 'faction_ids')
        """
        errors = []
        lenient_fields = lenient_fields or ['faction_ids']  # Default: be lenient with faction refs
        data = entity.model_dump()

        # Check that referenced IDs exist
        for key, value in data.items():
            if key in lenient_fields:
                # For lenient fields, just filter out invalid references silently
                if isinstance(value, list):
                    valid_refs = [ref_id for ref_id in value if self.world_db.get_entity(ref_id)]
                    if hasattr(entity, key):
                        setattr(entity, key, valid_refs)
                continue

            if key.endswith('_id') and value:
                if not self.world_db.get_entity(value):
                    errors.append(f"Referenced entity '{value}' does not exist")
            elif key.endswith('_ids') and isinstance(value, list):
                for ref_id in value:
                    if not self.world_db.get_entity(ref_id):
                        errors.append(f"Referenced entity '{ref_id}' does not exist")

        # Check world taboos aren't violated (simple keyword check)
        worlds = self.world_db.get_entities_by_type('world')
        if worlds:
            taboos = worlds[0].get('taboos', [])
            entity_text = json.dumps(data).lower()
            for taboo in taboos:
                if taboo.lower() in entity_text:
                    errors.append(f"Entity contains taboo concept: '{taboo}'")
                    
        return errors
    
    def register_and_continue(self, 
                              entity_type: str, 
                              entity: BaseModel,
                              context: GenerationContext) -> GenerationContext:
        """Register entity and return updated context for children."""
        entity_id = entity.model_dump().get('id', 'unknown')
        self.world_db.register_entity(entity_type, entity, context.generation_id)
        
        return GenerationContext(
            world_db=context.world_db,
            create_fn=context.create_fn,
            generation_id=context.generation_id,
            depth=context.depth + 1,
            max_depth=context.max_depth,
            parent_chain=context.parent_chain + [entity_id]
        )


class WorldGenerator:
    """
    High-level orchestrator for recursive world generation.
    """

    def __init__(self, engine: GenerationEngine, config: WorldConfig):
        self.engine = engine
        self.config = config
        
    def generate_world(self, seed_concept: str) -> WorldConcept:
        """Generate the root world concept."""
        context = GenerationContext(
            world_db=self.engine.world_db,
            create_fn=self.engine.client,
            generation_id=f"gen_{hashlib.md5(seed_concept.encode()).hexdigest()[:8]}"
        )

        system_prompt = self.config.render_prompt("world.system")

        world = self.engine.generate(
            response_model=WorldConcept,
            system_prompt=system_prompt,
            user_prompt=f"Create a world based on this concept:\n\n{seed_concept}",
            context=context
        )

        self.engine.register_and_continue('world', world, context)
        return world
    
    def generate_regions(self, world: WorldConcept, count: int = 5) -> list[Region]:
        """Generate regions for the world using two-phase approach."""
        context = GenerationContext(
            world_db=self.engine.world_db,
            create_fn=self.engine.client,
            generation_id=f"gen_regions_{world.id}",
            parent_chain=[world.id]
        )

        # Phase 1: Generate all region skeletons at once
        print(f"    [Phase 1: Generating {count} region outlines...]")
        skeleton_prompt = self.config.render_prompt("region.skeleton.system", count=count)

        skeletons = self.engine.generate(
            response_model=RegionSkeletonList,
            system_prompt=skeleton_prompt,
            user_prompt=f"""Create {count} unique region outlines for {world.name}.
Each must have a different theme, culture, and type of wrongness.""",
            context=context
        )

        # Phase 2: Expand each skeleton into full region
        print(f"    [Phase 2: Expanding region details...]")
        regions = []
        for i, skeleton in enumerate(skeletons.regions[:count]):
            print(f"      Expanding region: {skeleton.name}")
            expansion_prompt = self.config.render_prompt(
                "region.expansion.system",
                region_name=skeleton.name,
                region_concept=skeleton.concept
            )

            region = self.engine.generate(
                response_model=Region,
                system_prompt=expansion_prompt,
                user_prompt=f"""Expand "{skeleton.name}" into a complete region.
Concept: {skeleton.concept}""",
                context=context
            )

            region.world_id = world.id
            self.engine.register_and_continue('region', region, context)
            regions.append(region)

        return regions
    
    def generate_factions(self, world: WorldConcept, regions: list[Region],
                          count: int = 8) -> list[Faction]:
        """Generate factions using two-phase approach."""
        context = GenerationContext(
            world_db=self.engine.world_db,
            create_fn=self.engine.client,
            generation_id=f"gen_factions_{world.id}",
            parent_chain=[world.id]
        )

        region_ids = [r.id for r in regions]
        region_names = [r.name for r in regions]

        # Phase 1: Generate all faction skeletons at once
        print(f"    [Phase 1: Generating {count} faction outlines...]")
        skeleton_prompt = self.config.render_prompt("faction.skeleton.system", count=count)

        skeletons = self.engine.generate(
            response_model=FactionSkeletonList,
            system_prompt=skeleton_prompt,
            user_prompt=f"""Create {count} unique faction outlines for {world.name}.
Available regions: {region_names}
Each must have a different type and purpose.""",
            context=context
        )

        # Phase 2: Expand each skeleton into full faction
        print(f"    [Phase 2: Expanding faction details...]")
        factions = []
        for i, skeleton in enumerate(skeletons.factions[:count]):
            print(f"      Expanding faction: {skeleton.name} ({skeleton.role})")
            expansion_prompt = self.config.render_prompt(
                "faction.expansion.system",
                faction_name=skeleton.name,
                faction_type=skeleton.role,
                faction_concept=skeleton.concept,
                region_ids=region_ids
            )

            faction = self.engine.generate(
                response_model=Faction,
                system_prompt=expansion_prompt,
                user_prompt=f"""Expand "{skeleton.name}" ({skeleton.role}) into a complete faction.
Concept: {skeleton.concept}""",
                context=context
            )

            self.engine.register_and_continue('faction', faction, context)
            factions.append(faction)

        # Phase 3: Generate relationships between all factions
        print(f"    [Phase 3: Generating faction relationships...]")
        for faction in factions:
            other_factions = [f for f in factions if f.id != faction.id]
            if other_factions:
                relations = self._generate_faction_relations(faction, other_factions, context)
                faction.relations = relations

        return factions
    
    def _generate_faction_relations(self, new_faction: Faction,
                                     existing: list[Faction],
                                     context: GenerationContext) -> list[FactionRelation]:
        """Generate relationships between new faction and existing ones."""

        class RelationSet(BaseModel):
            relations: list[FactionRelation]

        existing_summary = "\n".join([
            f"- {f.id}: {f.name} - {f.goals[0] if f.goals else 'unknown goal'}"
            for f in existing
        ])

        relations_prompt = self.config.render_prompt("faction.relations.system")

        result = self.engine.generate(
            response_model=RelationSet,
            system_prompt=relations_prompt,
            user_prompt=f"""New faction: {new_faction.name}
Goals: {new_faction.goals}
Values: {new_faction.values}

Existing factions:
{existing_summary}

Generate relationships (target_faction_id must be one of the existing faction IDs).""",
            context=context
        )

        # Filter to only valid faction references
        valid_ids = {f.id for f in existing}
        return [r for r in result.relations if r.target_faction_id in valid_ids]
    
    def generate_characters_for_region(self, region: Region,
                                        factions: list[Faction],
                                        count: int = 10) -> list[Character]:
        """Generate characters for a region using two-phase approach."""
        context = GenerationContext(
            world_db=self.engine.world_db,
            create_fn=self.engine.client,
            generation_id=f"gen_chars_{region.id}",
            parent_chain=[region.world_id, region.id]
        )

        faction_ids = [f.id for f in factions]
        faction_names = [f.name for f in factions]

        # Phase 1: Generate all character skeletons at once
        print(f"    [Phase 1: Generating {count} character outlines...]")
        skeleton_prompt = self.config.render_prompt(
            "character.skeleton.system",
            count=count,
            region_name=region.name,
            region_culture=region.dominant_culture,
            region_tensions=region.current_tensions
        )

        skeletons = self.engine.generate(
            response_model=CharacterSkeletonList,
            system_prompt=skeleton_prompt,
            user_prompt=f"""Create {count} unique character outlines for {region.name}.
Each must have a DIFFERENT name and DIFFERENT role. No duplicates allowed.""",
            context=context
        )

        # Phase 2: Expand each skeleton into full character
        print(f"    [Phase 2: Expanding character details...]")
        characters = []
        for i, skeleton in enumerate(skeletons.characters[:count]):
            print(f"      Expanding character: {skeleton.name} ({skeleton.role})")
            expansion_prompt = self.config.render_prompt(
                "character.expansion.system",
                char_name=skeleton.name,
                char_role=skeleton.role,
                char_hook=skeleton.hook,
                region_name=region.name,
                region_culture=region.dominant_culture,
                faction_ids=faction_ids
            )

            char = self.engine.generate(
                response_model=Character,
                system_prompt=expansion_prompt,
                user_prompt=f"""Expand "{skeleton.name}" ({skeleton.role}) into a complete character.
Hook: {skeleton.hook}""",
                context=context
            )

            char.region_id = region.id
            self.engine.register_and_continue('character', char, context)
            characters.append(char)

        return characters
    
    def generate_dialog_tree(self, character: Character,
                              dialog_context: str = "on_interact") -> DialogTree:
        """Generate a complete dialog tree for a character."""
        context = GenerationContext(
            world_db=self.engine.world_db,
            create_fn=self.engine.client,
            generation_id=f"gen_dialog_{character.id}_{dialog_context}",
            parent_chain=[character.region_id, character.id]
        )

        # Build rich character context
        char_context = self.engine.world_db.build_context_for_entity(character.id)
        faction_contexts = []
        for fid in character.faction_ids:
            fc = self.engine.world_db.build_context_for_entity(fid)
            if fc:
                faction_contexts.append(fc)

        dialog_prompt = self.config.render_prompt(
            "dialog.system",
            char_name=character.name,
            char_role=character.role,
            char_personality=", ".join(character.personality_traits),
            char_speech=", ".join(character.speech_patterns),
            char_knowledge=", ".join(character.knowledge_domains)
        )

        dialog = self.engine.generate(
            response_model=DialogTree,
            system_prompt=dialog_prompt,
            user_prompt=f"""Generate dialog tree for {character.name} in context: {dialog_context}

Character's secrets they might hint at: {character.background.secrets}
Character's knowledge areas: {character.knowledge_domains}

Faction information:
{chr(10).join(faction_contexts) if faction_contexts else 'No faction affiliations'}""",
            context=context
        )

        # Fix up IDs
        dialog.character_id = character.id

        self.engine.register_and_continue('dialog_tree', dialog, context)
        return dialog


# MAIN ORCHESTRATION 
def generate_mmorpg_world(config: WorldConfig,
                           base_url: str = "http://localhost:8080/v1",
                           region_count: int = 5,
                           faction_count: int = 8,
                           chars_per_region: int = 10,
                           output_file: str = "generated_world.json",
                           resume: bool = False) -> dict:
    """
    Full pipeline: Generate world content using the provided config.

    Connects to a running llama-server at base_url for LLM generation.
    Generates regions, factions, characters, and dialog trees that fit the game's
    setting as defined in the config file.

    Saves progress incrementally to output_file after each generation step.
    If resume=True, loads existing progress from output_file and continues.
    Returns a dictionary containing all generated content.
    """

    engine = GenerationEngine(base_url=base_url)
    generator = WorldGenerator(engine, config)

    # Use seed from config
    seed_concept = config.seed_text

    # Track all generated content
    world = None
    regions = []
    factions = []
    all_characters = []
    all_dialogs = []

    # Try to resume from existing file
    if resume:
        if Path(output_file).exists():
            print(f"=== Resuming from {output_file} ===")
            with open(output_file, 'r', encoding='utf-8') as f:
                saved = json.load(f)

            # Restore world
            if saved.get('world'):
                world = WorldConcept(**saved['world'])
                engine.world_db.register_entity('world', world, 'resumed')
                print(f"  Restored world: {world.name}")

            # Restore regions
            for r_data in saved.get('regions', []):
                r = Region(**r_data)
                regions.append(r)
                engine.world_db.register_entity('region', r, 'resumed')
            if regions:
                print(f"  Restored {len(regions)} regions")

            # Restore factions
            for f_data in saved.get('factions', []):
                f = Faction(**f_data)
                factions.append(f)
                engine.world_db.register_entity('faction', f, 'resumed')
            if factions:
                print(f"  Restored {len(factions)} factions")

            # Restore characters
            for c_data in saved.get('characters', []):
                c = Character(**c_data)
                all_characters.append(c)
                engine.world_db.register_entity('character', c, 'resumed')
            if all_characters:
                print(f"  Restored {len(all_characters)} characters")

            # Restore dialogs
            for d_data in saved.get('dialog_trees', []):
                d = DialogTree(**d_data)
                all_dialogs.append(d)
                engine.world_db.register_entity('dialog_tree', d, 'resumed')
            if all_dialogs:
                print(f"  Restored {len(all_dialogs)} dialog trees")

            print()

    def save_progress():
        """Save current state to file."""
        result = {
            'world': world.model_dump() if world else None,
            'regions': [r.model_dump() for r in regions],
            'factions': [f.model_dump() for f in factions],
            'characters': [c.model_dump() for c in all_characters],
            'dialog_trees': [d.model_dump() for d in all_dialogs],
            'canonical_facts': [
                {'fact_id': f.fact_id, 'category': f.category,
                 'subject_id': f.subject_id, 'predicate': f.predicate,
                 'object_value': f.object_value}
                for f in engine.world_db.query_facts()
            ],
            '_generation_status': {
                'world_complete': world is not None,
                'regions_complete': len(regions),
                'factions_complete': len(factions),
                'characters_complete': len(all_characters),
                'dialogs_complete': len(all_dialogs)
            }
        }
        with open(output_file, 'w', encoding='utf-8') as f:
            json.dump(result, f, indent=2, ensure_ascii=False)
        print(f"  [Saved progress to {output_file}]")

    # Phase 1: World
    if not world:
        print(f"=== Phase 1: {config.game_name} - World Concept ===")
        world = generator.generate_world(seed_concept)
        print(f"Created world: {world.name}")
        save_progress()
    else:
        print("=== Phase 1: World (already complete) ===")

    # Phase 2: Regions
    if len(regions) < region_count:
        print(f"\n=== Phase 2: Regions of the Wrongness ({region_count}) ===")
        regions = generator.generate_regions(world, count=region_count)
        for r in regions:
            print(f"  - {r.name}: {r.dominant_culture}")
        save_progress()
    else:
        print(f"\n=== Phase 2: Regions (already complete: {len(regions)}) ===")

    # Phase 3: Factions
    if len(factions) < faction_count:
        print(f"\n=== Phase 3: Factions ({faction_count}) ===")
        factions = generator.generate_factions(world, regions, count=faction_count)
        for f in factions:
            print(f"  - {f.name}: {f.goals[0] if f.goals else 'no stated goal'}")
        save_progress()
    else:
        print(f"\n=== Phase 3: Factions (already complete: {len(factions)}) ===")

    # Phase 4: Characters
    expected_chars = region_count * chars_per_region
    if len(all_characters) < expected_chars:
        print(f"\n=== Phase 4: Survivors & Inhabitants ({chars_per_region} per region) ===")
        # Figure out which regions still need characters
        chars_per_region_map = {}
        for c in all_characters:
            chars_per_region_map[c.region_id] = chars_per_region_map.get(c.region_id, 0) + 1

        for region in regions:
            existing_count = chars_per_region_map.get(region.id, 0)
            if existing_count >= chars_per_region:
                print(f"  {region.name} (already complete: {existing_count} characters)")
                continue

            print(f"  Populating {region.name}...")
            needed = chars_per_region - existing_count
            chars = generator.generate_characters_for_region(region, factions, count=needed)
            all_characters.extend(chars)
            for c in chars:
                print(f"    - {c.name} ({c.role})")
            save_progress()
    else:
        print(f"\n=== Phase 4: Characters (already complete: {len(all_characters)}) ===")

    # Phase 5: Dialog Trees
    chars_with_dialogs = {d.character_id for d in all_dialogs}
    chars_needing_dialogs = [c for c in all_characters if c.id not in chars_with_dialogs]

    if chars_needing_dialogs:
        print(f"\n=== Phase 5: Dialog Trees ({len(chars_needing_dialogs)} remaining) ===")
        for i, char in enumerate(chars_needing_dialogs):
            print(f"  Writing dialog for {char.name} ({i+1}/{len(chars_needing_dialogs)})...")
            dialog = generator.generate_dialog_tree(char)
            all_dialogs.append(dialog)
            save_progress()
    else:
        print(f"\n=== Phase 5: Dialog Trees (already complete: {len(all_dialogs)}) ===")

    # Final export
    return {
        'world': world.model_dump(),
        'regions': [r.model_dump() for r in regions],
        'factions': [f.model_dump() for f in factions],
        'characters': [c.model_dump() for c in all_characters],
        'dialog_trees': [d.model_dump() for d in all_dialogs],
        'canonical_facts': [
            {'fact_id': f.fact_id, 'category': f.category,
             'subject_id': f.subject_id, 'predicate': f.predicate,
             'object_value': f.object_value}
            for f in engine.world_db.query_facts()
        ]
    }

if __name__ == "__main__":
    import argparse
    import sys

    parser = argparse.ArgumentParser(description="Generate MMORPG world content")
    parser.add_argument("--config", default="world_config.yaml", help="Path to world config YAML file")
    parser.add_argument("--resume", action="store_true", help="Resume from existing generated_world.json")
    parser.add_argument("--base-url", default="http://localhost:8080/v1", help="llama-server endpoint")
    parser.add_argument("--regions", type=int, default=5, help="Number of regions to generate")
    parser.add_argument("--factions", type=int, default=8, help="Number of factions to generate")
    parser.add_argument("--chars-per-region", type=int, default=10, help="Characters per region")
    parser.add_argument("--output", default="generated_world.json", help="Output file")
    args = parser.parse_args()

    try:
        config = WorldConfig.load(args.config)
        print(f"Loaded config for: {config.game_name}")
    except ConfigError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)

    result = generate_mmorpg_world(
        config=config,
        base_url=args.base_url,
        region_count=args.regions,
        faction_count=args.factions,
        chars_per_region=args.chars_per_region,
        output_file=args.output,
        resume=args.resume
    )

    print(f"\n=== Generation Complete ===")
    print(f"{config.game_name} now has {len(result['characters'])} inhabitants with dialog trees")
    print(f"Total canonical facts recorded: {len(result['canonical_facts'])}")
    print(f"Output saved to: {args.output}")
