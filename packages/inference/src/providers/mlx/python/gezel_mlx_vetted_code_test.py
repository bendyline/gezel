"""Stdlib tests for gezel_mlx_vetted_code.py; the registration test runs where transformers is installed.

Run: python3 gezel_mlx_vetted_code_test.py
"""

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import gezel_mlx_vetted_code as vetted  # noqa: E402

QWEN4 = vetted.VETTED_ROOT / "qwen4"
TOKENIZER_MAP = {
    "tokenizer_class": "Qwen4Tokenizer",
    "auto_map": {"AutoTokenizer": ["tokenization_qwen4.Qwen4Tokenizer", None]},
}
PROCESSOR_MAP = {
    "processor_class": "Qwen4VLProcessor",
    "auto_map": {"AutoProcessor": "processing_qwen4.Qwen4VLProcessor"},
}


def model(files=(), **configs):
    """A model folder holding the named vetted copies and the given configs."""
    folder = Path(tempfile.mkdtemp(prefix="gezel-vetted-test-"))
    for name in files:
        shutil.copyfile(QWEN4 / name, folder / name)
    for name, value in configs.items():
        (folder / f"{name}.json").write_text(json.dumps(value))
    return folder


def refused(folder, *expected):
    try:
        vetted.check_model_dir(folder)
    except vetted.VettedCodeError as exc:
        for text in expected:
            assert text in str(exc), (text, str(exc))
        return
    raise AssertionError("expected VettedCodeError")


def test_shipped_copies_are_the_reviewed_bytes():
    for bundle in vetted.load_manifest()["bundles"]:
        vetted.verify_vetted_copies(bundle)


def test_manifest_requires_only_pinned_files():
    for bundle in vetted.load_manifest()["bundles"]:
        for file_name, deps in bundle.get("requires", {}).items():
            assert file_name in bundle["files"], file_name
            assert all(dep in bundle["files"] for dep in deps), deps
        for target in bundle["classes"].values():
            assert f"{target.rsplit('.', 1)[0]}.py" in bundle["files"], target


def test_model_naming_no_bundle_code_needs_nothing():
    folder = model(tokenizer_config={"tokenizer_class": "Qwen2Tokenizer"})
    assert vetted.check_model_dir(folder) == []


def test_unrelated_remote_code_is_left_to_transformers():
    folder = model(tokenizer_config={"auto_map": {"AutoTokenizer": ["tokenization_foo.Foo", None]}})
    assert vetted.check_model_dir(folder) == []


def test_another_repositorys_code_never_matches_a_bundle():
    ref = "someone/repo--tokenization_qwen4.Qwen4Tokenizer"
    folder = model(tokenizer_config={"auto_map": {"AutoTokenizer": [ref, None]}})
    assert vetted.check_model_dir(folder) == []


def test_matching_tokenizer_files_use_the_bundle():
    folder = model(["tokenization_qwen4.py", "encoding_qwen4.py"], tokenizer_config=TOKENIZER_MAP)
    assert [b["id"] for b in vetted.check_model_dir(folder)] == ["qwen4"]


def test_a_missing_dependency_is_refused():
    folder = model(["tokenization_qwen4.py"], tokenizer_config=TOKENIZER_MAP)
    refused(folder, "encoding_qwen4.py", "does not include it")


def test_a_changed_file_is_refused_with_its_hash():
    folder = model(["tokenization_qwen4.py", "encoding_qwen4.py"], tokenizer_config=TOKENIZER_MAP)
    with (folder / "encoding_qwen4.py").open("ab") as handle:
        handle.write(b"\nimport os\n")
    refused(folder, "encoding_qwen4.py differs", "Qwen/Qwen4-35B-A3B", "SHA-256 is")


def test_the_processor_needs_the_tokenizer_files_too():
    folder = model(["processing_qwen4.py", "encoding_qwen4.py"], processor_config=PROCESSOR_MAP)
    refused(folder, "tokenization_qwen4.py")
    shutil.copyfile(QWEN4 / "tokenization_qwen4.py", folder / "tokenization_qwen4.py")
    assert [b["id"] for b in vetted.check_model_dir(folder)] == ["qwen4"]


def test_a_class_name_alone_still_needs_the_files():
    folder = model(tokenizer_config={"tokenizer_class": "Qwen4TokenizerFast"})
    refused(folder, "tokenization_qwen4.py")


def test_a_damaged_vetted_copy_stops_install():
    root = Path(tempfile.mkdtemp(prefix="gezel-vetted-root-"))
    shutil.copytree(vetted.VETTED_ROOT, root / "gezel_vetted")
    bundle = vetted.load_manifest(root / "gezel_vetted")["bundles"][0]
    (root / "gezel_vetted" / "qwen4" / "tokenization_qwen4.py").write_text("print('changed')\n")
    try:
        vetted.verify_vetted_copies(bundle, root / "gezel_vetted")
    except vetted.VettedCodeError as exc:
        assert "Reinstall" in str(exc)
    else:
        raise AssertionError("expected VettedCodeError")


def test_install_registers_local_classes():
    try:
        import transformers  # noqa: F401
    except ImportError:
        print("  skip test_install_registers_local_classes (no transformers)")
        return
    from transformers.models.auto.processing_auto import processor_class_from_name
    from transformers.models.auto.tokenization_auto import tokenizer_class_from_name

    bundles = vetted.load_manifest()["bundles"]
    assert vetted.install(bundles) == ["Qwen4Tokenizer", "Qwen4VLProcessor"]
    tokenizer = tokenizer_class_from_name("Qwen4Tokenizer")
    processor = processor_class_from_name("Qwen4VLProcessor")
    assert tokenizer.__module__ == "gezel_vetted.qwen4.tokenization_qwen4", tokenizer.__module__
    assert processor.__module__ == "gezel_vetted.qwen4.processing_qwen4", processor.__module__


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for test in tests:
        test()
    print(f"PASS gezel_mlx_vetted_code ({len(tests)} tests)")
