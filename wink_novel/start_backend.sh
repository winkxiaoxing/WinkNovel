#!/usr/bin/env bash
set -e

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export PYTHONPATH="$PWD${PYTHONPATH:+:$PYTHONPATH}"

reload_args=(--reload)
if [[ "${1:-}" == --no-reload ]]; then
    reload_args=()
    shift
fi

if [[ -n "${VIRTUAL_ENV:-}" && -x "$VIRTUAL_ENV/bin/python" ]]; then
    python_executable="$VIRTUAL_ENV/bin/python"
elif [[ -n "${CONDA_PREFIX:-}" && -x "$CONDA_PREFIX/bin/python" ]]; then
    python_executable="$CONDA_PREFIX/bin/python"
elif command -v python >/dev/null 2>&1; then
    python_executable=python
else
    python_executable=python3
fi

if [[ ! -s frontend/dist/index.html ]]; then
    if ! command -v npm >/dev/null 2>&1; then
        echo "前端尚未构建。请先安装 Node.js 22.12+ 和 npm 10.9+，再运行本脚本。" >&2
        exit 1
    fi

    if [[ ! -x frontend/node_modules/.bin/vite ]]; then
        echo "正在安装前端依赖…"
        npm --prefix frontend ci --include=dev --no-audit --no-fund
    fi

    echo "正在构建前端…"
    npm --prefix frontend run build

    if [[ ! -s frontend/dist/index.html ]]; then
        echo "前端构建没有生成 frontend/dist/index.html，服务未启动。" >&2
        exit 1
    fi
fi

exec "$python_executable" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 "${reload_args[@]}" "$@"
