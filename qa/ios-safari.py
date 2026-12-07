"""Check the published storefront in the Safari app on booted Apple simulators."""
import base64
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = "https://ssrjkk.github.io/our-jamon/site-v2/"
OUT = Path("evidence")
OUT.mkdir(exist_ok=True)

def sim(*args, timeout=180):
    return subprocess.check_output(["xcrun", "simctl", *args], text=True, timeout=timeout)

def driver(path, data=None, method=None):
    req = urllib.request.Request("http://127.0.0.1:4444" + path,
                                 data=json.dumps(data).encode() if data is not None else None,
                                 headers={"Content-Type": "application/json"}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=80) as res:
            return json.load(res)["value"]
    except urllib.error.HTTPError as err:
        raise RuntimeError(err.read().decode()[:1200]) from err

def check_device(device, runtime):
    uid, name = device["udid"], device["name"]
    print("Booting", runtime, name, flush=True)
    sim("bootstatus", uid, "-b", timeout=540)
    for key in ["RemoteAutomationEnabled", "WebKitDeveloperExtrasEnabledPreferenceKey"]:
        sim("spawn", uid, "defaults", "write", "com.apple.mobilesafari", key, "-bool", "YES")
    caps = {"browserName":"Safari", "platformName":"iOS",
            "safari:useSimulator":True, "safari:deviceUDID":uid}
    sid = None
    try:
        session = driver("/session", {"capabilities":{"alwaysMatch":caps}})
        sid = "/session/" + session["sessionId"]
        print("Safari session", session["capabilities"], flush=True)
    except Exception as exc:
        print("Using simulator screen recognition:", exc, flush=True)
    routes = [("home", "#/", "хамон"), ("catalog", "#/catalog", "каталог"),
              ("checkout", "#/checkout", "последний шаг"), ("privacy", "#/privacy", "конфиденциальность")]
    try:
        for view, route, expected in routes:
            shot = OUT / (name + "-" + view + ".png")
            if sid:
                driver(sid+"/url", {"url":BASE+route})
                script = """const v=document.querySelector('[data-view="'+arguments[0]+'"]');
                const r=document.documentElement;
                return {visible:!!(v&&v.getBoundingClientRect().height),url:location.href,
                width:r.clientWidth,scrollWidth:r.scrollWidth,title:v?.querySelector('h1')?.innerText}"""
                for _ in range(10):
                    facts = driver(sid+"/execute/sync", {"script":script,"args":[view]})
                    if facts["visible"] and facts["title"]: break
                    time.sleep(1)
                if (not facts["visible"] or not facts["title"] or facts["url"] != BASE+route
                        or facts["scrollWidth"] > facts["width"]):
                    raise AssertionError(facts)
                shot.write_bytes(base64.b64decode(driver(sid+"/screenshot")))
            else:
                sim("openurl", uid, BASE+route)
                for delay in [5, 6, 8]:
                    time.sleep(delay)
                    sim("io", uid, "screenshot", str(shot))
                    recognized = subprocess.check_output(["/tmp/screen-text",str(shot)],text=True)
                    ocr = " ".join(recognized.lower().split())
                    if expected in ocr or (view == "checkout" and "оформление" in ocr and "в корзине пусто" in ocr): break
                else: raise AssertionError("Expected heading "+expected+"; got "+recognized[:600])
                facts = {"screenText":ocr[:600]}
            print("PASS",name,view,facts,flush=True)
            with (OUT/"routes.jsonl").open("a") as out:
                print(json.dumps({"runtime":runtime,"device":name,"view":view,**facts},ensure_ascii=False),file=out)
    finally:
        if sid: driver(sid,method="DELETE")

runtime_id = "com.apple.CoreSimulator.SimRuntime.iOS-" + sys.argv[1]
available = json.loads(sim("list","devices","available","-j"))["devices"]
print("Installed runtimes",list(available))
selected = json.loads(os.environ["MODELS"])
devices = [d for d in available.get(runtime_id, []) if d["name"] in selected]
if {d["name"] for d in devices} != set(selected):
    sys.exit("Missing requested model: "+str(selected))
if not devices: sys.exit("Missing runtime "+runtime_id)
process = subprocess.Popen(["safaridriver","-p","4444"])
failed = []
for device in devices:
    try: check_device(device, runtime_id)
    except Exception as exc:
        print("FAIL",device["name"],repr(exc),flush=True)
        failed.append(device["name"])
    finally:
        subprocess.run(["xcrun","simctl","shutdown",device["udid"]],check=False)
process.terminate()
if failed: sys.exit("Failed: " + ", ".join(failed))
