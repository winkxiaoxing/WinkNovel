"""
WinkNovel 打包启动入口
双击 exe 后：自动启动 FastAPI 后端，并在默认浏览器中打开前端页面
"""

import sys
import os
import argparse
import socket
import threading
import time
import webbrowser

PORT = 8000


def _parse_args(argv=None):
    parser = argparse.ArgumentParser(add_help=True, description="启动 WinkNovel 服务")
    parser.add_argument(
        "--headless",
        action="store_true",
        help="只启动服务，不打开浏览器（供独立桌宠 / 桌面壳使用）",
    )
    parser.add_argument("--port", type=int, default=PORT, help="监听端口，默认 8000")
    args, _unknown = parser.parse_known_args(argv)
    args.headless = bool(args.headless or os.environ.get("WINKNOVEL_HEADLESS") == "1")
    if not 1 <= int(args.port) <= 65535:
        parser.error("--port 必须在 1–65535 之间")
    return args


def _is_port_in_use(port: int) -> bool:
    """检查端口是否已被占用（用户重复双击 exe 的场景）"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


def open_browser(port: int = PORT):
    """等待服务器启动后打开浏览器（PyInstaller 冷启动较慢，多等一会儿）"""
    for _ in range(75):          # 最多等 15 秒
        time.sleep(0.2)
        if _is_port_in_use(port):
            break
    webbrowser.open(f"http://localhost:{port}")


if __name__ == "__main__":
    options = _parse_args()
    port = int(options.port)
    # ── 设置工作目录为 exe 同级目录 ───────────────────────────────────────────
    if getattr(sys, "frozen", False):
        os.chdir(os.path.dirname(sys.executable))

    # ── 端口已占用 → 说明程序已在运行，直接开浏览器即可 ─────────────────────
    if _is_port_in_use(port):
        if not options.headless:
            webbrowser.open(f"http://localhost:{port}")
        sys.exit(0)

    # ── 后台线程：等服务就绪后自动打开浏览器 ─────────────────────────────────
    if not options.headless:
        t = threading.Thread(target=open_browser, args=(port,), daemon=True)
        t.start()

    # ── 启动 FastAPI 服务 ─────────────────────────────────────────────────────
    # 必须直接传 app 对象（不能传字符串），否则 PyInstaller 打包后 importlib 找不到模块
    import uvicorn
    from backend.main import app  # 导入 app 对象

    uvicorn.run(
        app,
        host="127.0.0.1",
        port=port,
        reload=False,          # 打包模式必须 False
        log_level="info",
        # The native renderer authenticates through a short-lived query token.
        # Do not persist request URLs from the headless desktop sidecar.
        access_log=not options.headless,
    )
