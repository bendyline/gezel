"""Give a model its tokenizer or processor code only from Gezel's reviewed copies.

Some checkpoints ship their tokenizer or processor as Python and name it in an
``auto_map`` (Qwen4: ``tokenization_qwen4.Qwen4Tokenizer``). transformers
imports that file from the model folder only with trust_remote_code, which
Gezel never turns on. ``gezel_vetted/`` instead carries unmodified copies of
the code Gezel reviewed, each pinned by SHA-256 in its ``manifest.json``.

``check_model_dir`` runs before a model loads. When its tokenizer or processor
config names code a bundle provides, the model's own copy of every file that
code needs must hash to the pin, which shows the checkpoint was published
against the reviewed code. The model's file is never imported. A missing or
different file refuses the model. Configs that name no bundle code are left to
transformers, unchanged.

``install`` registers the bundle's classes with transformers, so
AutoTokenizer and AutoProcessor take them as local code and never read the
``auto_map``.

To add or refresh a bundle: review every file, copy it byte for byte into
``gezel_vetted/<id>/`` with its LICENSE, and record the upstream repo, the
revision and each file's SHA-256 in ``manifest.json``. Never edit a copied
file: this module and ``vetted-code.test.ts`` compare bytes.

Imports neither oMLX nor MLX at module level, so its suite runs on a bare
python3.
"""

from __future__ import annotations

import hashlib
import importlib
import json
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

VETTED_ROOT = Path(__file__).resolve().parent / "gezel_vetted"

# The configs that may name tokenizer or processor code.
_CODE_CONFIGS = (
    "tokenizer_config.json",
    "processor_config.json",
    "preprocessor_config.json",
    "video_preprocessor_config.json",
)
_CLASS_FIELDS = ("tokenizer_class", "processor_class")


class VettedCodeError(RuntimeError):
    """A model names reviewed code but does not carry the reviewed files."""


def load_manifest(root: Path = VETTED_ROOT) -> Dict[str, Any]:
    return json.loads((root / "manifest.json").read_text(encoding="utf-8"))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def _read_json(path: Path) -> Optional[Dict[str, Any]]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def _auto_map_refs(value: Any) -> Iterable[str]:
    """Every ``module.Class`` string in an auto_map entry (str, or [slow, fast])."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, (list, tuple)):
        for item in value:
            if isinstance(item, str):
                yield item


def code_references(model_dir: Path) -> List[Tuple[str, str]]:
    """``(config file, reference)`` for each piece of code the configs name.

    A reference is ``module.Class`` from an auto_map (an ``owner/repo--`` prefix,
    which points at another repository, is kept so it never matches a local
    bundle file), or a bare class name from ``tokenizer_class`` or
    ``processor_class``.
    """
    refs: List[Tuple[str, str]] = []
    for name in _CODE_CONFIGS:
        config = _read_json(model_dir / name)
        if config is None:
            continue
        auto_map = config.get("auto_map")
        if isinstance(auto_map, dict):
            for value in auto_map.values():
                refs.extend((name, ref) for ref in _auto_map_refs(value))
        for field in _CLASS_FIELDS:
            value = config.get(field)
            if isinstance(value, str) and value:
                refs.append((name, value))
    return refs


def _bundle_file_for(bundle: Dict[str, Any], ref: str) -> Optional[str]:
    """The bundle file that provides ``ref``, or None when it provides nothing by that name."""
    for target in bundle["classes"].values():
        module, class_name = target.rsplit(".", 1)
        names = {class_name, class_name + "Fast"}
        if ref in names or ref in {f"{module}.{name}" for name in names}:
            return f"{module}.py"
    return None


def check_model_dir(model_dir: Path, manifest: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    """The bundles ``model_dir`` needs; raises VettedCodeError when its files do not match."""
    manifest = manifest if manifest is not None else load_manifest()
    needed: Dict[str, Dict[str, Any]] = {}
    for config_name, ref in code_references(model_dir):
        for bundle in manifest["bundles"]:
            provided = _bundle_file_for(bundle, ref)
            if provided is None:
                continue
            required = [provided, *bundle.get("requires", {}).get(provided, [])]
            for file_name in required:
                pinned = bundle["files"][file_name]
                path = model_dir / file_name
                if not path.is_file():
                    raise VettedCodeError(
                        f"{config_name} names {ref}, which needs {file_name}, and this model "
                        f"does not include it. Gezel uses its reviewed copy of that code only "
                        f"for a model published with the same file."
                    )
                actual = sha256_file(path)
                if actual != pinned:
                    raise VettedCodeError(
                        f"This model's {file_name} differs from the copy Gezel reviewed "
                        f"({bundle['upstream']['repo']} at {bundle['upstream']['revision'][:12]}), "
                        f"so Gezel will not load it. Its SHA-256 is {actual}."
                    )
            needed[bundle["id"]] = bundle
    return list(needed.values())


def verify_vetted_copies(bundle: Dict[str, Any], root: Path = VETTED_ROOT) -> None:
    """Gezel's own copies must still be the reviewed bytes before any of them is imported."""
    for file_name, pinned in bundle["files"].items():
        path = root / bundle["id"] / file_name
        if not path.is_file() or sha256_file(path) != pinned:
            raise VettedCodeError(
                f"Gezel's reviewed copy of {bundle['id']}/{file_name} is missing or changed. "
                f"Reinstall Gezel's MLX engine."
            )


def install(bundles: Iterable[Dict[str, Any]], root: Path = VETTED_ROOT) -> List[str]:
    """Register each bundle's classes with transformers; returns the class names registered."""
    from transformers import AutoProcessor, AutoTokenizer, PretrainedConfig

    registered: List[str] = []
    for bundle in bundles:
        verify_vetted_copies(bundle, root)
        for kind, target in bundle["classes"].items():
            module_name, class_name = target.rsplit(".", 1)
            module = importlib.import_module(f"{root.name}.{bundle['id']}.{module_name}")
            cls = getattr(module, class_name)
            # A registry key only, never instantiated: transformers' register()
            # takes a config class, and looks the code up by class name.
            key = type(
                f"GezelVetted{class_name}Key",
                (PretrainedConfig,),
                {"model_type": f"gezel_vetted_{bundle['id']}_{kind}"},
            )
            if kind == "tokenizer":
                AutoTokenizer.register(key, tokenizer_class=cls, exist_ok=True)
            elif kind == "processor":
                AutoProcessor.register(key, cls, exist_ok=True)
            else:
                raise VettedCodeError(f"unknown vetted class kind: {kind}")
            registered.append(class_name)
    return registered
