"""
Configuration Loader for World Generation Pipeline

Loads game-specific prompts and lore from YAML config files,
enabling the generation system to be reused for different game contexts.
"""

from __future__ import annotations
from dataclasses import dataclass, field
from typing import Optional, Any
from pathlib import Path
import yaml


class ConfigError(Exception):
    """Raised when config loading or validation fails."""
    pass


@dataclass
class WorldConfig:
    """
    Loaded world configuration providing access to prompts and lore.

    Usage:
        config = WorldConfig.load("world_config.yaml")
        prompt = config.render_prompt("world.system", count=5)
    """

    # Raw config data
    _data: dict = field(repr=False)

    # Cached values
    _game_name: str = field(default="", init=False)
    _seed_text: str = field(default="", init=False)
    _setting_context: str = field(default="", init=False)
    _tone_requirements: str = field(default="", init=False)
    _dialog_philosophy: str = field(default="", init=False)
    _naming_style: str = field(default="", init=False)
    _character_naming: str = field(default="", init=False)

    def __post_init__(self):
        """Initialize cached values from config data."""
        self._game_name = self._data.get("metadata", {}).get("game_name", "Unknown Game")

        seed = self._data.get("seed", {})
        self._seed_text = seed.get("text", "")

        builders = self._data.get("context_builders", {})
        self._setting_context = builders.get("setting_context", "")
        self._tone_requirements = builders.get("tone_requirements", "")
        self._dialog_philosophy = builders.get("dialog_philosophy", "")

        naming = self._data.get("naming", {})
        self._naming_style = naming.get("guidance", "")

        char_naming = naming.get("character", [])
        self._character_naming = "\n".join(f"- {line}" for line in char_naming)

    @classmethod
    def load(cls, path: str | Path) -> "WorldConfig":
        """
        Load configuration from a YAML file.

        Args:
            path: Path to the YAML config file

        Returns:
            WorldConfig instance

        Raises:
            ConfigError: If file not found or invalid
        """
        path = Path(path)

        if not path.exists():
            raise ConfigError(
                f"Config file not found: {path}\n"
                f"Please provide a valid world configuration file.\n"
                f"See world_config.yaml for the expected format."
            )

        try:
            with open(path, 'r', encoding='utf-8') as f:
                data = yaml.safe_load(f)
        except yaml.YAMLError as e:
            raise ConfigError(f"Invalid YAML in config file: {e}")

        if not isinstance(data, dict):
            raise ConfigError("Config file must contain a YAML mapping at the root level")

        # Validate required sections
        required_sections = ["metadata", "prompts"]
        missing = [s for s in required_sections if s not in data]
        if missing:
            raise ConfigError(f"Config missing required sections: {missing}")

        return cls(_data=data)

    @property
    def game_name(self) -> str:
        """Get the game name from config."""
        return self._game_name

    @property
    def seed_text(self) -> str:
        """Get the full seed concept text."""
        return self._seed_text

    @property
    def setting_context(self) -> str:
        """Get the setting context for prompts."""
        return self._setting_context

    @property
    def tone_requirements(self) -> str:
        """Get the tone requirements for prompts."""
        return self._tone_requirements

    @property
    def dialog_philosophy(self) -> str:
        """Get the dialog philosophy guidelines."""
        return self._dialog_philosophy

    @property
    def naming_style(self) -> str:
        """Get the naming style guidance."""
        return self._naming_style

    @property
    def character_naming(self) -> str:
        """Get character naming guidelines as formatted string."""
        return self._character_naming

    def get_dialog_examples(self) -> str:
        """Get formatted dialog examples."""
        examples = self._data.get("dialog_examples", [])
        return "\n".join(f'- "{ex}"' for ex in examples)

    def get_condition_types(self) -> str:
        """Get comma-separated condition types."""
        mechanics = self._data.get("dialog_mechanics", {})
        types = mechanics.get("condition_types", [])
        return ", ".join(types)

    def get_effect_types(self) -> str:
        """Get comma-separated effect types."""
        mechanics = self._data.get("dialog_mechanics", {})
        types = mechanics.get("effect_types", [])
        return ", ".join(types)

    def get_prompt(self, path: str) -> str:
        """
        Get a prompt template by dot-notation path.

        Args:
            path: Dot-notation path like "world.system" or "region.skeleton.system"

        Returns:
            The prompt template string

        Raises:
            ConfigError: If prompt not found
        """
        parts = path.split(".")
        current = self._data.get("prompts", {})

        for part in parts:
            if isinstance(current, dict) and part in current:
                current = current[part]
            else:
                raise ConfigError(f"Prompt not found: {path}")

        if not isinstance(current, str):
            raise ConfigError(f"Prompt path '{path}' does not resolve to a string")

        return current

    def render_prompt(self, path: str, **kwargs) -> str:
        """
        Get a prompt template and substitute variables.

        Common variables available automatically:
        - game_name: The game name from config
        - setting_context: The setting context text
        - tone_requirements: The tone requirements text
        - dialog_philosophy: Dialog philosophy guidelines
        - naming_style: Naming style guidance
        - character_naming: Character naming guidelines
        - dialog_examples: Formatted dialog examples
        - condition_types: Comma-separated condition types
        - effect_types: Comma-separated effect types

        Additional variables can be passed as kwargs.

        Args:
            path: Dot-notation path to the prompt
            **kwargs: Additional template variables

        Returns:
            The rendered prompt string
        """
        template = self.get_prompt(path)

        # Build the full context with automatic variables
        context = {
            "game_name": self._game_name,
            "setting_context": self._setting_context,
            "tone_requirements": self._tone_requirements,
            "dialog_philosophy": self._dialog_philosophy,
            "naming_style": self._naming_style,
            "character_naming": self._character_naming,
            "dialog_examples": self.get_dialog_examples(),
            "condition_types": self.get_condition_types(),
            "effect_types": self.get_effect_types(),
        }

        # Override with provided kwargs
        context.update(kwargs)

        # Perform substitution - use format_map to handle missing keys gracefully
        try:
            return template.format_map(SafeDict(context))
        except KeyError as e:
            raise ConfigError(f"Missing template variable in prompt '{path}': {e}")

    def get_raw(self, path: str, default: Any = None) -> Any:
        """
        Get raw config data by dot-notation path.

        Args:
            path: Dot-notation path like "metadata.version" or "creatures"
            default: Default value if path not found

        Returns:
            The config value at the path, or default
        """
        parts = path.split(".")
        current = self._data

        for part in parts:
            if isinstance(current, dict) and part in current:
                current = current[part]
            else:
                return default

        return current


class SafeDict(dict):
    """Dict that returns the key wrapped in braces for missing keys."""
    def __missing__(self, key):
        return "{" + key + "}"


def load_config(path: str | Path = "world_config.yaml") -> WorldConfig:
    """
    Convenience function to load a world config.

    Args:
        path: Path to config file (default: world_config.yaml)

    Returns:
        Loaded WorldConfig instance
    """
    return WorldConfig.load(path)
