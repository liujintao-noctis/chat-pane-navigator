"""Check source syntax without creating build files in the checkout."""

from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[1]


def main():
    paths = sorted(path for folder in ("src", "scripts", "tests")
                   for path in (ROOT / folder).rglob("*") if path.is_file())
    for path in paths:
        if path.suffix == ".py":
            compile(path.read_bytes(), str(path.relative_to(ROOT)), "exec")
        elif path.suffix in {".js", ".cjs"}:
            subprocess.run(["node", "--check", str(path)], check=True)
        elif path.suffix == ".sh" or path == ROOT / "src/launch":
            subprocess.run(["sh", "-n", str(path)], check=True)
    print("JavaScript、Python 和启动脚本语法检查通过")


if __name__ == "__main__":
    main()
