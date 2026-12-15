#!/bin/bash
# macOS 一键启动脚本（ADR-006）：双击后在终端运行。
# 检查 Node.js >= 20 与构建产物，然后启动本机静态服务器并自动打开浏览器。
set -u
cd "$(dirname "$0")" || exit 1

pause_and_exit() {
  echo ""
  if [ "${EDA_NO_PAUSE:-}" != "1" ]; then
    read -r -p "按回车键退出..." _ || true
  fi
  exit 1
}

NODE_MISSING_MSG="未检测到 Node.js。请先安装 Node.js 20 LTS 或更高版本（https://nodejs.org/），安装完成后重新双击本脚本；或联系技术同事协助安装。"
NODE_LOW_MSG="当前 Node.js 版本过低。请安装 Node.js 20 LTS 或更高版本（https://nodejs.org/），安装完成后重新双击本脚本；或联系技术同事协助安装。"

if ! command -v node >/dev/null 2>&1; then
  echo "$NODE_MISSING_MSG"
  pause_and_exit
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null)"
case "$NODE_MAJOR" in
  ''|*[!0-9]*)
    echo "$NODE_MISSING_MSG"
    pause_and_exit
    ;;
esac

if [ "$NODE_MAJOR" -lt 20 ]; then
  NODE_VER="$(node -v 2>/dev/null)"
  echo "当前 Node.js 版本为 ${NODE_VER}。${NODE_LOW_MSG}"
  pause_and_exit
fi

if [ ! -f "dist/index.html" ]; then
  echo "未找到构建产物，请使用发布包，或在开发机运行 npm ci && npm run build 后再启动。"
  pause_and_exit
fi

exec node server/launch.mjs "$@"
