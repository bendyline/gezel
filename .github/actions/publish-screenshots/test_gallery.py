import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import unquote
from html.parser import HTMLParser

from gallery import build


class Images(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []

    def handle_starttag(self, tag, attrs):
        if tag == "img":
            self.paths.append(unquote(dict(attrs)["src"]))


class GalleryTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.temp.name)

    def test_partial_gallery_survives_and_links_resolve_offline(self):
        source = Path("packages/app/ux-screenshots")
        for name in ["chat/composer.png", "portrait/iphone-home & workshop.png"]:
            image = source / name
            image.parent.mkdir(parents=True, exist_ok=True)
            image.write_bytes(b"capture")
        (source / "portrait/iphone-audit.json").write_text("[]")
        build("browser", "failure")
        root = Path("artifacts/screenshots-browser")
        parser = Images()
        page = (root / "index.html").read_text(encoding="utf-8")
        self.assertIn("iPhone layout in Chromium", page)
        parser.feed(page)
        self.assertEqual(len(parser.paths), 2)
        self.assertTrue(all((root / path).read_bytes() == b"capture" for path in parser.paths))
        self.assertTrue((root / "gallery/portrait/iphone-audit.json").is_file())
        with self.assertRaises(SystemExit):
            build("browser", "success")

    def test_portable_requires_both_phone_and_tablet_on_success(self):
        source = Path("artifacts/mobile-smoke")
        source.mkdir(parents=True)
        (source / "phone-navigation.png").touch()
        with self.assertRaises(SystemExit):
            build("portable", "success")
        (source / "tablet-project.png").touch()
        build("portable", "success")


if __name__ == "__main__":
    unittest.main()
