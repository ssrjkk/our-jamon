from pathlib import Path
import subprocess as sp
import sys
import json
import re
import time

base = "https://ssrjkk.github.io/our-jamon/site-v2/"
routes = {"home":("#/", ["и всё", "выбрать сценарий", "упаковываем в вакуум"]),
          "catalog":("#/catalog", ["хамон куском", "цены как в лавке", "весовой кусок"]),
          "checkout":("#/checkout", ["регистрации и онлайн", "соберём заказ", "в корзине пусто"]),
          "privacy":("#/privacy", ["какие данные", "сколько храним", "удаление и вопросы"])}
out = Path("evidence")
out.mkdir(exist_ok=True)
def sim(*args,timeout=140):
    return sp.check_output(["xcrun","simctl",*args],text=True,timeout=timeout)
def read_screen(uid, name, view):
    shot = out/f"{name}-{view}.png"
    sim("io",uid,"screenshot",str(shot))
    sp.run(["sips","-Z","1350",str(shot),"--out","/tmp/safari-ocr/small.png"],check=True,stdout=sp.DEVNULL)
    result = sp.run(["tesseract","/tmp/safari-ocr/small.png","stdout","--tessdata-dir","/tmp/safari-ocr","-l","rus","--psm","11"],capture_output=True,timeout=45,text=True,check=True)
    return " ".join(result.stdout.lower().split())
runtime,shard,count = sys.argv[1:]
runtime_id = "com.apple.CoreSimulator.SimRuntime.iOS-"+runtime
version = re.match(r"[0-9]+-[0-9]+",runtime)[0]
available = json.loads(sim("list","devices","available","-j"))["devices"]
models = sorted(available.get(runtime_id, []),key=lambda d:d["name"])[int(shard)::int(count)]
if not models:sys.exit("No devices in "+runtime_id)
failed=[]
for device in models:
    name,uid = device["name"],device["udid"]
    print("Booting",runtime_id,name,flush=True)
    try:
        sim("bootstatus",uid,"-b",timeout=540)
        sim("launch",uid,"com.apple.mobilesafari",timeout=120)
        time.sleep(8)
        for view,(fragment,markers) in routes.items():
            try:
                ok=False
                for attempt in range(2):
                    sim("openurl",uid,base+"?qa="+view+str(attempt)+fragment)
                    for delay in (8,10):
                        time.sleep(delay)
                        ocr=read_screen(uid,name,view)
                        if any(m in ocr for m in markers):
                            print("PASS",name,view,{"screenText":ocr[:600]},flush=True)
                            ok=True
                            break
                    if ok:break
                if not ok: raise ValueError("Unexpected screen: "+ocr[:350])
            except Exception as e:
                print("FAIL",name,repr(e),flush=True)
                failed.append((name,view))
    except Exception as e:
        print("FAIL",name,repr(e),flush=True)
        failed.append((name,"boot"))
    finally:
        sp.run(["xcrun","simctl","shutdown",uid],check=False)
if failed: sys.exit(str(failed))
