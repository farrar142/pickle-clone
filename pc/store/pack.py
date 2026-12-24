"""웹 스토어에 올릴 zip 을 만든다: `python3 pc/store/pack.py [out.zip]`.

`key` 는 뺀다(스토어가 ID 를 정한다). 이름은 스토어의 것으로 바꾼다.
"""

import json
import pathlib
import sys
import zipfile

extension = pathlib.Path(__file__).resolve().parent.parent / "extension"
out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "pickle-extension.zip")

with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
    for path in sorted(extension.rglob("*")):
        name = path.relative_to(extension).as_posix()
        if not path.is_file() or name.startswith(("tests/", "node_modules/")):
            continue
        if name == "manifest.json":
            manifest = json.loads(path.read_text(encoding="utf-8"))
            del manifest["key"]
            manifest["name"] = "피클 클론"
            archive.writestr(name, json.dumps(manifest, ensure_ascii=False, indent=2))
        else:
            archive.write(path, name)
print(out)
