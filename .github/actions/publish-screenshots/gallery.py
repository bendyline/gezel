"""Build an offline gallery from the screenshots actually captured in a CI job."""

import argparse
from html import escape
from pathlib import Path
from shutil import copyfile
from urllib.parse import quote

SUITES = {
    "browser": ("Chromium desktop and responsive web", Path("packages/app/ux-screenshots"),
                ["chat/*.png", "portrait/small-*.png", "portrait/iphone-*.png", "responsive/*.png"]),
    "electron": ("Electron desktop", Path("packages/app/screenshots"), ["**/*.png"]),
    "portable": ("Portable app in Chromium", Path("artifacts/mobile-smoke"), ["phone-*.png", "tablet-*.png"]),
}


def build(suite, outcome):
    title, source, expected = SUITES[suite]
    output = Path("artifacts") / f"screenshots-{suite}"
    output.mkdir(parents=True, exist_ok=True)
    sources = {"gallery": source}
    if suite != "portable":
        sources["test-results"] = Path("packages/app/test-results")
    sections = {}
    for label, root in sources.items():
        for image in sorted(root.rglob("*.png")):
            relative = image.relative_to(root)
            destination = output / label / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            copyfile(image, destination)
            url = quote(destination.relative_to(output).as_posix())
            caption = escape(image.stem)
            section = (Path(label) / relative.parent).as_posix()
            if suite == "browser" and section == "gallery/portrait":
                profile = image.stem.partition("-")[0]
                section = {"small": "Portrait · small phone", "iphone": "Portrait · iPhone layout in Chromium"}.get(profile, section)
            elif suite == "portable" and label == "gallery":
                section = image.stem.partition("-")[0].capitalize()
            sections.setdefault(section, []).append(
                f'<figure><a href="{url}"><img loading="lazy" src="{url}" alt="{caption}"></a>'
                f'<figcaption>{caption}</figcaption></figure>'
            )
    # Keep the existing keyed manifest and its relative links alongside the images.
    for name in ("manifest.json", "INDEX.md"):
        if (source / name).is_file():
            (output / "gallery").mkdir(exist_ok=True)
            copyfile(source / name, output / "gallery" / name)
    if suite == "browser":
        for report in (source / "portrait").glob("*-audit.json"):
            dest = output / "gallery/portrait" / report.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            copyfile(report, dest)
    count = sum(map(len, sections.values()))
    missing = [pattern for pattern in expected if not any(source.glob(pattern))]
    status = f"{count} screenshots · test outcome {outcome}"
    if missing:
        status += " · missing captures matching " + ", ".join(missing)
    gallery = "".join(
        f"<section><h2>{escape(group)}</h2><div>{''.join(cards)}</div></section>"
        for group, cards in sorted(sections.items())
    )
    page = f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title><style>
body{{font:16px system-ui;margin:2rem;color:#20242a;background:#fafafa}}
section div{{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,16rem),1fr));gap:1rem}}
figure{{margin:0;padding:.6rem;background:white;border:1px solid #ccc}}
img{{width:100%;height:13rem;object-fit:contain}} figcaption,h2{{overflow-wrap:anywhere}}
</style><main><h1>{title}</h1><p>{escape(status)}</p>{gallery}</main></html>"""
    (output / "index.html").write_text(page, encoding="utf-8")
    print(status)
    if outcome == "success" and missing:
        raise SystemExit("Expected screenshot groups are missing from a successful run")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suite", choices=SUITES)
    parser.add_argument("outcome", choices=["success", "failure"])
    args = parser.parse_args()
    build(args.suite, args.outcome)
