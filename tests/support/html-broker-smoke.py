"""Exercise the same HtmlHost broker used by the Windows app with synthetic files."""
import ctypes as c
from ctypes import wintypes as w
import json
import msvcrt
import pathlib
import subprocess
import sys
import tempfile
import time

windows = c.WinDLL("kernel32", use_last_error=True)
windows.GetCurrentProcess.restype = w.HANDLE
windows.DuplicateHandle.argtypes = [
    w.HANDLE, w.HANDLE, w.HANDLE, c.POINTER(w.HANDLE), w.DWORD, w.BOOL, w.DWORD,
]


class Broker:
    def __init__(self, exe, directory):
        self.process = subprocess.Popen(
            [str(exe), "--broker", str(directory)], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, text=True, encoding="utf-8",
        )

    def transfer(self, file):
        result = w.HANDLE()
        ok = windows.DuplicateHandle(
            windows.GetCurrentProcess(), msvcrt.get_osfhandle(file.fileno()),
            int(self.process._handle), c.byref(result), 0, False, 2,
        )
        if not ok:
            raise c.WinError(c.get_last_error())
        return result.value

    def request(self, **data):
        self.process.stdin.write(json.dumps(data) + "\n")
        self.process.stdin.flush()
        response = self.process.stdout.readline()
        assert response, "The broker stopped before replying"
        return json.loads(response)

    def wait_for(self, event):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if self.request(op="status").get("event") == event:
                return
            time.sleep(0.1)
        raise AssertionError(f"Missing broker event: {event}")

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.write('{"op":"stop"}\n')
        self.process.stdin.close()
        assert self.process.wait(timeout=20) == 0


def run(executable, base, number):
    workspace = base / "workspace"
    profile = workspace / "ebb48429-ec2a-4d6c-a4bd-d35ab68a51d1" / "6a695a55-f02b-4c97-bf31-29ed3ad44cb6" / "profile"
    broker = Broker(executable, workspace)
    try:
        data = []
        for name, mime in [("index.htm", "text/html"), ("lib/part.mjs", "text/javascript")]:
            path = base / name
            with path.open("rb") as file:
                data.append(dict(key=name, mime=mime, handle=broker.transfer(file), length=path.stat().st_size))
        assert broker.request(
            origin="work://synthetic-host-test.invalid/", entry="index.htm",
            profile=str(profile), resources=data,
        )["ok"]
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if broker.request(op="find", text=f"Stored visit {number}")["matches"] == 1:
                break
            time.sleep(0.1)
        else:
            raise AssertionError("Module or retained localStorage was unavailable")
        assert "denied.json" in broker.request(op="status")["text"]

        assert broker.request(op="test-input", text="folder")["ok"]
        time.sleep(0.4)
        assert broker.request(op="status")["event"] != "input"
        assert broker.request(op="test-input", text="single")["ok"]
        broker.wait_for("input")
        ticket = broker.request(op="input-begin")["ticket"]
        assert broker.request(op="input", ticket=ticket)["ok"]
        assert not broker.request(op="input", ticket=ticket)["ok"]
        assert broker.request(op="find", text="Selected synthetic marker")["matches"] == 0

        assert broker.request(op="test-input", text="single")["ok"]
        broker.wait_for("input")
        rejected = broker.request(op="input-begin")["ticket"]
        with (base / ("x" * 241 + ".txt")).open("rb") as long_name:
            denied = broker.request(op="input", ticket=rejected, window=broker.transfer(long_name),
                                    text="x" * 241 + ".txt")
        assert not denied["ok"] and "ファイル名" in denied["text"]
        assert broker.request(op="status").get("event") != "input"

        assert broker.request(op="test-input", text="single")["ok"]
        broker.wait_for("input")
        ticket = broker.request(op="input-begin")["ticket"]
        with (base / "sample.txt").open("rb") as selected:
            assert broker.request(op="input", ticket=ticket, window=broker.transfer(selected), text="sample.txt")["ok"]
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if broker.request(op="find", text="Selected synthetic marker")["matches"] == 1:
                break
            time.sleep(0.1)
        else:
            raise AssertionError("The staged single-file input did not reach the work")
        assert broker.request(op="arm-output")["ok"]
        assert broker.request(op="test-output")["ok"]
        try:
            broker.wait_for("output:txt")
        except AssertionError as failure:
            raise AssertionError(broker.request(op="test-output-status")) from failure
        target = base / f"saved-{number}.txt"
        with target.open("xb") as destination:
            assert broker.request(op="save-output", window=broker.transfer(destination))["ok"]
        assert target.read_text(encoding="utf-8") == "Generated synthetic marker"
        if number == 2:
            assert broker.request(op="test-input", text="single")["ok"]
            broker.wait_for("input")
            stale = broker.request(op="input-begin")["ticket"]
            assert broker.request(op="reload")["ok"]
            assert not broker.request(op="input", ticket=stale)["ok"]
            assert broker.request(op="find", text="Selected synthetic marker")["matches"] == 0
    finally:
        broker.close()
    assert not list(workspace.glob("session-*"))


def main():
    exe = pathlib.Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory(prefix="eagleclone-broker-") as tmp:
        base = pathlib.Path(tmp)
        (base / "index.htm").write_text("""<!doctype html><meta charset=utf-8>
            <input type=file id=probe-file><input type=file id=probe-directory webkitdirectory>
            <p id=result></p><button id=probe-output>Output</button><script type=module src=lib/part.mjs></script>""", encoding="utf-8")
        (base / "lib").mkdir()
        (base / "denied.json").write_text('{"synthetic":true}', encoding="utf-8")
        (base / "lib" / "part.mjs").write_text("""
            const number = +(localStorage.getItem('number') ?? 0) + 1;
            localStorage.setItem('number', String(number));
            document.body.append('Stored visit ' + number);
            fetch('./denied.json').catch(() => {});
            document.querySelector('#probe-file').onchange = async event => {
              document.querySelector('#result').textContent = await event.target.files[0]?.text();
            };
            document.querySelector('#probe-output').onclick = () => {
              const object = URL.createObjectURL(new Blob(['Generated synthetic marker'], {type:'text/plain'}));
              const link = Object.assign(document.createElement('a'), {href:object, download:'generated.txt'});
              link.click();
              setTimeout(() => URL.revokeObjectURL(object), 30_000);
            };""", encoding="utf-8")
        (base / "sample.txt").write_text("Selected synthetic marker", encoding="utf-8")
        (base / ("x" * 241 + ".txt")).write_text("Rejected synthetic name", encoding="utf-8")
        run(exe, base, 1)
        run(exe, base, 2)
        missing = Broker(exe, base / "missing-workspace")
        try:
            bad = missing.request(origin="work://synthetic-missing-entry.invalid/",
                                  entry="missing.htm", profile="", resources=[])
            assert not bad["ok"] and "読み込み" in bad["text"] and "隔離" not in bad["text"]
        finally:
            missing.close()
        print("PASS: resources, one-time file selection and navigation revocation, generated output, kept storage, teardown")


if __name__ == "__main__":
    main()
