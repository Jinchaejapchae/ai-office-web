"""index.html이 읽는 화면 코드가 빠짐없이 있고 ?v= 값이 모두 같은지 확인한다."""

import re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
html = (root / "index.html").read_text(encoding="utf-8")
tags = re.findall(r'(?:src|href)="(js/[^"?]+|app\.js|style\.css)\?v=(\w+)"', html)
scripts = [path for path, _ in tags if path.endswith(".js")]
on_disk = {p.relative_to(root).as_posix() for p in (root / "js").glob("*.js")} | {"app.js"}

assert len(scripts) == len(set(scripts)), "같은 파일을 두 번 읽음"
assert set(scripts) == on_disk, f"index.html과 js/ 폴더가 다름: {sorted(set(scripts) ^ on_disk)}"
assert scripts[-1] == "app.js", "app.js는 마지막이어야 함"
assert len({version for _, version in tags}) == 1, f"?v= 값이 서로 다름: {sorted({v for _, v in tags})}"
print(f"ok: {len(scripts)}개")
