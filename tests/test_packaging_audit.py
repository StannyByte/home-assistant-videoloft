"""Packaging, dependency and public-release checks.

These tests are mostly Home Assistant-free: they assert the repository
packaging contracts (manifest, HACS metadata, translations, services,
blueprints, brand assets, vendored libraries, panel imports, view
authentication and secret/private-path hygiene). The two Home Assistant
fixture tests cover diagnostics and service registration.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import re
import struct
import sys
from pathlib import Path
from types import SimpleNamespace
import xml.etree.ElementTree as ET

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Import before the Home Assistant fixture runs: the HA test plugin installs
# its own testing_config ``custom_components`` package into sys.modules when
# the ``hass`` fixture starts.
from custom_components.videoloft import diagnostics, services  # noqa: E402
from custom_components.videoloft.media import MEDIA_PREFIX  # noqa: E402
from custom_components.videoloft.runtime import VideoloftRuntime  # noqa: E402

COMPONENT = ROOT / "custom_components" / "videoloft"
PANEL = COMPONENT / "panel"
VENDOR = PANEL / "vendor"
BLUEPRINTS = COMPONENT / "blueprints" / "automation" / "videoloft"

HA_BASELINE = (2026, 2, 0)
PANEL_STATIC_URL = "/videoloft_panel"


class _BlueprintLoader(yaml.SafeLoader):
    """YAML loader that preserves Home Assistant ``!input`` tags."""


def _construct_input(loader: yaml.SafeLoader, node: yaml.Node) -> tuple[str, str]:
    return ("__input__", loader.construct_scalar(node))


_BlueprintLoader.add_constructor("!input", _construct_input)


def _load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _input_names(node: object) -> set[str]:
    names: set[str] = set()
    if isinstance(node, tuple) and len(node) == 2 and node[0] == "__input__":
        names.add(str(node[1]))
    elif isinstance(node, dict):
        for key, value in node.items():
            names.update(_input_names(key))
            names.update(_input_names(value))
    elif isinstance(node, list):
        for item in node:
            names.update(_input_names(item))
    return names


def _reconstruct_string_node(node: ast.AST) -> str | None:
    """Return a source-like string for Constant/JoinedStr nodes."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        parts: list[str] = []
        for value in node.values:
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                parts.append(value.value)
            elif isinstance(value, ast.FormattedValue):
                parts.append("{" + ast.unparse(value.value) + "}")
        return "".join(parts)
    return None


def _https_strings_in_python(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.JoinedStr):
            text = _reconstruct_string_node(node)
            if text and ("http://" in text or "https://" in text):
                found.append(text)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            if "http://" in node.value or "https://" in node.value:
                found.append(node.value)
    return found


def test_manifest_contract_is_valid_for_modern_ha() -> None:
    """Manifest is valid JSON with the expected custom-integration contract."""
    manifest = _load_json(COMPONENT / "manifest.json")
    assert manifest["domain"] == "videoloft"
    assert COMPONENT.name == manifest["domain"]
    assert manifest["name"] == "Videoloft"
    assert re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?", manifest["version"])
    assert manifest["config_flow"] is True
    assert manifest["integration_type"] == "hub"
    assert manifest["iot_class"] == "cloud_polling"
    assert manifest["documentation"].startswith("https://")
    assert manifest["issue_tracker"].startswith("https://")
    assert isinstance(manifest["codeowners"], list) and manifest["codeowners"]
    # aiohttp is already a Home Assistant dependency; no runtime pip
    # requirement should be needed for this component.
    assert not manifest.get("requirements")
    assert manifest["dependencies"] == [
        "http",
        "frontend",
        "panel_custom",
        "websocket_api",
    ]

    # No unknown manifest keys relative to Home Assistant's Manifest schema.
    from homeassistant.loader import Manifest

    allowed = set(Manifest.__annotations__)
    assert set(manifest) <= allowed


def test_manifest_dependency_modules_exist() -> None:
    """Every manifest dependency is a real installed HA integration."""
    manifest = _load_json(COMPONENT / "manifest.json")
    for domain in manifest["dependencies"]:
        spec = importlib.util.find_spec(f"homeassistant.components.{domain}")
        assert spec is not None and spec.origin is not None, domain
        dependency_manifest = Path(spec.origin).parent / "manifest.json"
        assert dependency_manifest.is_file(), domain
        data = _load_json(dependency_manifest)
        assert data["domain"] == domain


def test_hacs_json_contract() -> None:
    """hacs.json is valid and advertises the verified HA compatibility floor."""
    hacs = _load_json(ROOT / "hacs.json")
    assert hacs["name"] == "Videoloft"
    assert re.fullmatch(r"\d{4}\.\d+\.\d+", str(hacs["homeassistant"]))
    version = tuple(int(part) for part in hacs["homeassistant"].split("."))
    assert version >= HA_BASELINE
    assert (COMPONENT / "manifest.json").is_file()
    assert (COMPONENT / "brand" / "icon.png").is_file()
    assert (COMPONENT / "translations" / "en.json").is_file()


def test_strings_and_english_translation_parity() -> None:
    """strings.json and translations/en.json are identical and complete."""
    strings_path = COMPONENT / "strings.json"
    english_path = COMPONENT / "translations" / "en.json"
    strings = _load_json(strings_path)
    english = _load_json(english_path)
    assert strings == english

    for raw in (
        strings_path.read_text(encoding="utf-8"),
        english_path.read_text(encoding="utf-8"),
    ):
        assert "[%key:" not in raw

    config = strings["config"]
    assert config["step"]["user"]["title"]
    assert config["step"]["user"]["data"]["email"]
    assert config["step"]["user"]["data"]["password"]
    assert config["step"]["reauth_confirm"]["title"]
    for error in ("invalid_auth", "cannot_connect", "unknown", "already_configured"):
        assert config["error"][error]
    for abort in ("already_configured", "already_in_progress", "reauth_successful"):
        assert config["abort"][abort]
    assert strings["options"]["step"]["init"]["title"]
    assert "lpr_triggers" in strings["options"]["step"]["init"]["data"]
    assert strings["options"]["error"]["unknown"]
    assert strings["issues"]["auth_failed"]["title"]
    assert strings["issues"]["auth_failed"]["description"]


def test_services_yaml_parses_and_matches_service_fields() -> None:
    """services.yaml is valid YAML with valid selectors and expected fields."""
    from homeassistant.helpers import selector

    services = yaml.safe_load(
        (COMPONENT / "services.yaml").read_text(encoding="utf-8")
    )
    expected = {
        "refresh": {"entry_id": False},
        "download_event": {
            "entry_id": False,
            "camera_uidd": True,
            "event_id": True,
            "filename": False,
        },
        "snapshot": {
            "entry_id": False,
            "camera_uidd": True,
            "filename": False,
        },
    }
    assert isinstance(services, dict)
    assert set(services) == set(expected)
    for service_name, fields in expected.items():
        service = services[service_name]
        assert service["name"]
        assert service["description"]
        assert set(service["fields"]) == set(fields)
        for field_name, required in fields.items():
            field = service["fields"][field_name]
            assert field["name"]
            assert bool(field.get("required", False)) is required
            if "selector" in field:
                selector.validate_selector(field["selector"])
    source = (COMPONENT / "services.py").read_text(encoding="utf-8")
    for service_name in expected:
        assert service_name in source


def test_blueprints_parse_and_validate_with_ha_schema() -> None:
    """Blueprints load with Home Assistant's automation blueprint schema."""
    from homeassistant.components.automation.config import (
        AUTOMATION_BLUEPRINT_SCHEMA,
    )
    from homeassistant.components.blueprint import Blueprint
    from homeassistant.util.yaml import parse_yaml

    files = sorted(BLUEPRINTS.glob("*.yaml"))
    assert {path.name for path in files} == {
        "camera_offline.yaml",
        "lpr_plate_detected.yaml",
        "smart_event_detected.yaml",
    }
    for path in files:
        text = path.read_text(encoding="utf-8")
        raw = yaml.load(text, Loader=_BlueprintLoader)
        assert isinstance(raw, dict)
        assert raw["blueprint"]["domain"] == "automation"
        assert raw["blueprint"]["name"]
        assert raw["blueprint"]["description"]
        inputs = raw["blueprint"].get("input", {})
        assert isinstance(inputs, dict) and inputs
        assert _input_names(raw) <= set(inputs), path.name
        assert "trigger" in raw
        assert "action" in raw

        ha_data = parse_yaml(text)
        blueprint = Blueprint(
            ha_data,
            expected_domain="automation",
            schema=AUTOMATION_BLUEPRINT_SCHEMA,
        )
        assert blueprint.domain == "automation"
        assert set(blueprint.inputs) == set(inputs)


def _png_size(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    assert data[12:16] == b"IHDR"
    return struct.unpack(">II", data[16:24])


def test_brand_assets_format_and_sizes() -> None:
    """Brand PNGs/SVG have the expected Marketplace sizes and valid formats."""
    assert _png_size(COMPONENT / "brand" / "icon.png") == (256, 256)
    assert _png_size(COMPONENT / "brand" / "icon@2x.png") == (512, 512)
    svg = ET.fromstring((COMPONENT / "brand" / "icon.svg").read_text(encoding="utf-8"))
    assert svg.tag.endswith("svg")
    assert svg.attrib.get("width") == "256"
    assert svg.attrib.get("height") == "256"
    assert svg.attrib.get("viewBox") == "0 0 256 256"


def test_vendor_libraries_and_license_files_present() -> None:
    """Vendored media libraries, versions and license files are present."""
    required = (
        "mpegts.min.js",
        "hls.light.min.js",
        "LICENSE-mpegts.txt",
        "LICENSE-hls.txt",
        "README.md",
    )
    for name in required:
        path = VENDOR / name
        assert path.is_file(), name
        assert path.stat().st_size > 0, name

    mpegts = (VENDOR / "mpegts.min.js").read_text(encoding="utf-8")
    hls = (VENDOR / "hls.light.min.js").read_text(encoding="utf-8")
    assert '"1.8.2"' in mpegts
    assert "1.7.5" in hls

    mpegts_license = (VENDOR / "LICENSE-mpegts.txt").read_text(encoding="utf-8")
    hls_license = (VENDOR / "LICENSE-hls.txt").read_text(encoding="utf-8")
    assert "Apache License" in mpegts_license
    assert "Version 2.0" in mpegts_license
    assert "Apache License" in hls_license
    assert "Version 2.0" in hls_license
    assert "Dailymotion" in hls_license

    readme = (VENDOR / "README.md").read_text(encoding="utf-8")
    assert "1.8.2" in readme
    assert "1.7.5" in readme
    assert "no cdn" in readme.lower()


def test_panel_module_imports_resolve() -> None:
    """All panel relative/static imports and referenced assets exist."""
    js_files = sorted(PANEL.glob("*.js"))
    assert js_files
    checked = 0
    for js_file in js_files:
        text = js_file.read_text(encoding="utf-8")
        specifiers: list[str] = []
        for match in re.finditer(
            r"""(?m)^\s*(?:import|export)\s+[^\n]*?\bfrom\s+["']([^"']+)["']""",
            text,
        ):
            specifiers.append(match.group(1))
        for match in re.finditer(
            r"""(?m)^\s*import\s+["']([^"']+)["']""", text
        ):
            specifiers.append(match.group(1))
        for match in re.finditer(
            r"""(?<![\w$."'])import\s*\(\s*["']([^"']+)["']""", text
        ):
            specifiers.append(match.group(1))
        for spec in specifiers:
            if spec.startswith("."):
                target = (js_file.parent / spec.split("?", 1)[0]).resolve()
                assert target.is_file(), f"{js_file.name} imports missing {spec}"
                checked += 1
            elif spec.startswith(f"{PANEL_STATIC_URL}/"):
                target = PANEL / spec[len(PANEL_STATIC_URL) + 1 :].split("?", 1)[0]
                assert target.is_file(), f"{js_file.name} imports missing {spec}"
                checked += 1
            else:
                pytest.fail(f"Unexpected panel import in {js_file.name}: {spec}")
        for match in re.finditer(
            r"""new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)""",
            text,
        ):
            spec = match.group(1)
            assert spec.startswith("."), f"{js_file.name}: {spec}"
            target = (js_file.parent / spec.split("?", 1)[0]).resolve()
            assert target.is_file(), f"{js_file.name} references missing {spec}"
            checked += 1
        for match in re.finditer(
            r"""["'](/videoloft_panel/[^"']+)["']""", text
        ):
            spec = match.group(1).split("?", 1)[0]
            target = PANEL / spec[len(PANEL_STATIC_URL) + 1 :]
            assert target.is_file(), f"{js_file.name} references missing {spec}"
            checked += 1
    assert checked >= 10


def test_panel_has_no_external_cdn_or_unexpected_urls() -> None:
    """Runtime panel assets do not load CDN/external scripts or styles."""
    panel_files = sorted(
        [path for path in PANEL.glob("*.js")]
        + [path for path in PANEL.glob("*.css")]
    )
    assert panel_files
    allowed_hosts = {"app.videoloft.com", "www.w3.org", "localhost"}
    forbidden = re.compile(
        r"unpkg|jsdelivr|cdnjs|googleapis|gstatic|fontawesome|cdn\.|@import",
        re.IGNORECASE,
    )
    url_re = re.compile(r"https?://[^\s\"'<>)]+")
    for path in panel_files:
        text = path.read_text(encoding="utf-8")
        assert not forbidden.search(text), path.name
        assert "eval(" not in text, path.name
        assert "new Function(" not in text, path.name
        for match in url_re.finditer(text):
            url = match.group(0)
            parsed = url.split("://", 1)[1].split("/", 1)
            host = parsed[0]
            assert host in allowed_hosts, f"{path.name}: {url}"
            if host == "www.w3.org":
                assert url.startswith("http://www.w3.org/2000/svg"), url
    # Same-origin vendor modules are only referenced via local static paths.
    for js_file in sorted(PANEL.glob("*.js")):
        text = js_file.read_text(encoding="utf-8")
        for match in re.finditer(r"https?://[^\s\"']*vendor", text):
            pytest.fail(f"Remote vendor reference in {js_file.name}: {match.group(0)}")


def test_no_unauthenticated_http_views_besides_media_views() -> None:
    """Only signed-token media views under /api/videoloft/media opt out of auth."""
    media_views = COMPONENT / "media_views.py"
    expected_views = {
        "_MediaBaseView",
        "MediaThumbnailView",
        "MediaEventThumbnailView",
        "MediaHlsPlaylistView",
        "MediaHlsSegmentView",
        "MediaWhepView",
        "MediaEventStillView",
        "MediaEventClipView",
    }
    unauth_classes: list[tuple[str, str]] = []
    registered_elsewhere: list[str] = []
    view_base_classes: dict[str, tuple[Path, list[str]]] = {}
    all_classes: dict[str, tuple[Path, list[str]]] = {}

    for py_file in sorted(COMPONENT.rglob("*.py")):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.ClassDef):
                bases = [ast.unparse(base) for base in node.bases]
                all_classes[node.name] = (py_file, bases)
                for item in node.body:
                    targets: list[ast.AST] = []
                    value: ast.AST | None = None
                    if isinstance(item, ast.Assign):
                        targets = list(item.targets)
                        value = item.value
                    elif isinstance(item, ast.AnnAssign) and item.value is not None:
                        targets = [item.target]
                        value = item.value
                    if any(
                        isinstance(target, ast.Name)
                        and target.id == "requires_auth"
                        for target in targets
                    ):
                        if isinstance(value, ast.Constant) and value.value is False:
                            unauth_classes.append((py_file.name, node.name))
            if isinstance(node, ast.Call) and isinstance(
                node.func, ast.Attribute
            ):
                if node.func.attr == "register_view" and py_file != media_views:
                    registered_elsewhere.append(py_file.name)

    # Compute classes that (transitively) inherit HomeAssistantView.
    def inherits_view(name: str, seen: set[str] | None = None) -> bool:
        seen = seen or set()
        if name in seen or name not in all_classes:
            return False
        seen.add(name)
        _, bases = all_classes[name]
        for base in bases:
            base_name = base.split(".")[-1]
            if base_name.endswith("HomeAssistantView"):
                return True
            if inherits_view(base_name, seen):
                return True
        return False

    for name, (py_file, _bases) in all_classes.items():
        if inherits_view(name):
            view_base_classes[name] = (py_file, all_classes[name][1])

    assert view_base_classes, "expected HomeAssistantView subclasses"
    for name, (py_file, _bases) in view_base_classes.items():
        assert py_file == media_views, f"HTTP view outside media_views.py: {name}"
        assert name in expected_views, f"unexpected HTTP view: {name}"

    assert unauth_classes, "expected signed media views with requires_auth=False"
    for filename, class_name in unauth_classes:
        assert filename == media_views.name, f"{filename}:{class_name}"
        assert class_name in expected_views
    assert not registered_elsewhere

    # Every concrete media URL must be a token-scoped media prefix route.
    assert MEDIA_PREFIX == "/api/videoloft/media"
    tree = ast.parse(media_views.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if not isinstance(node, ast.ClassDef) or node.name not in expected_views:
            continue
        for item in node.body:
            if isinstance(item, ast.Assign) and any(
                isinstance(target, ast.Name) and target.id == "url"
                for target in item.targets
            ):
                text = _reconstruct_string_node(item.value)
                if text is not None:
                    assert text.startswith(("{MEDIA_PREFIX}/{token}", "/api/videoloft/media/{token}")), text
    source = media_views.read_text(encoding="utf-8")
    assert "cors_allowed = False" in source


def test_no_secrets_or_private_absolute_paths_in_release_sources() -> None:
    """Shipped component and contributor sources contain no obvious credentials."""
    private_path = re.compile(
        r"(?:/home/[A-Za-z0-9._-]+|/Users/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+)"
    )
    secret_patterns = [
        re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
        re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}"),
        re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"),
        re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}"),
        re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
        re.compile(r"\bAIza[0-9A-Za-z_-]{20,}"),
        re.compile(r"\bsk-[A-Za-z0-9_-]{20,}"),
        re.compile(r"\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}"),
    ]
    text_suffixes = {".py", ".json", ".yaml", ".yml", ".md", ".js", ".mjs", ".css", ".svg", ".txt"}
    checked = 0
    for directory in (COMPONENT, ROOT / "tests", ROOT / "tools"):
        for path in sorted(directory.rglob("*")):
            if not path.is_file() or path.suffix not in text_suffixes:
                continue
            if path.parent == VENDOR and path.name.endswith(".min.js"):
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            rel = path.relative_to(ROOT)
            assert not private_path.search(text), f"private path in {rel}"
            for pattern in secret_patterns:
                assert not pattern.search(text), f"secret-like value in {rel}"
            checked += 1
    assert checked > 40


def test_backend_http_hosts_are_only_expected_videoloft_domains() -> None:
    """Python source only constructs Videoloft/manything URLs or dynamic hosts."""
    checked = 0
    for py_file in sorted(COMPONENT.glob("*.py")):
        for text in _https_strings_in_python(py_file):
            if "http://" in text and "https://" not in text:
                pytest.fail(f"unexpected plain HTTP URL in {py_file.name}: {text}")
            if "https://" not in text:
                continue
            rest = text.split("https://", 1)[1]
            host = rest.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
            if not host:
                continue
            if host.startswith("{"):
                # Dynamic hosts come from authenticated API data (logger/wowza)
                # or the regional Manything auth host template.
                assert (
                    "manything.com" in text
                    or "videoloft.com" in text
                    or "logger" in host
                    or "host" in host
                ), f"unexpected dynamic host in {py_file.name}: {text}"
            else:
                assert host.endswith(".manything.com") or host.endswith(
                    ".videoloft.com"
                ), f"unexpected host in {py_file.name}: {text}"
            checked += 1
    assert checked >= 10


def test_python_relative_imports_resolve() -> None:
    """All package-relative Python imports resolve to files in the component."""
    checked = 0
    for py_file in sorted(COMPONENT.rglob("*.py")):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        package_dir = py_file.parent
        for node in ast.walk(tree):
            if not isinstance(node, ast.ImportFrom) or node.level == 0:
                continue
            base = package_dir
            for _ in range(node.level - 1):
                base = base.parent
            if node.module:
                target = base.joinpath(*node.module.split("."))
            else:
                target = base
            if target.with_suffix(".py").is_file() or (target / "__init__.py").is_file():
                checked += 1
                continue
            pytest.fail(f"unresolved relative import in {py_file.name}: {node.module}")
    assert checked > 0


async def test_diagnostics_redacted_and_platform_callable() -> None:
    """Diagnostics entry point is exposed and redacts sensitive data."""
    import inspect

    assert inspect.iscoroutinefunction(
        diagnostics.async_get_config_entry_diagnostics
    )
    runtime = VideoloftRuntime(entry_id="entry-synthetic", api=SimpleNamespace())
    runtime.coordinator = SimpleNamespace(
        data=[
            {
                "uid": "synthetic-owner",
                "id": 1,
                "name": "Synthetic Front",
                "model": "SyntheticCam",
                "logger": "logger.example.invalid",
                "mainstreamLive": 1,
            }
        ]
    )
    hass = SimpleNamespace(
        data={"videoloft": {"entry-synthetic": runtime}},
    )
    entry = SimpleNamespace(entry_id="entry-synthetic", options={})
    result = await diagnostics.async_get_config_entry_diagnostics(hass, entry)
    assert result["loaded"] is True
    assert result["camera_count"] == 1
    assert result["cameras"][0]["uidd"] == "synthetic-owner.1"
    dumped = json.dumps(result)
    assert "logger.example.invalid" not in dumped
    assert "password" not in dumped.lower()
    assert "token" not in dumped.lower()


async def test_services_registration_and_schemas(hass) -> None:
    """Services register idempotently with schemas matching services.yaml."""
    import voluptuous as vol

    from homeassistant.core import SupportsResponse

    await services.async_register_services(hass)
    await services.async_register_services(hass)
    registered = hass.services.async_services_for_domain(services.DOMAIN)
    assert set(registered) == {"refresh", "download_event", "snapshot"}
    for service in registered.values():
        assert service.supports_response is SupportsResponse.OPTIONAL

    assert registered["refresh"].schema({}) == {}
    assert registered["snapshot"].schema({"camera_uidd": "owner.1"}) == {
        "camera_uidd": "owner.1"
    }
    assert registered["download_event"].schema(
        {"camera_uidd": "owner.1", "event_id": "event-1"}
    ) == {"camera_uidd": "owner.1", "event_id": "event-1"}
    with pytest.raises(vol.Invalid):
        registered["snapshot"].schema({})
    with pytest.raises(vol.Invalid):
        registered["download_event"].schema({"camera_uidd": "owner.1"})
