#!/usr/bin/env bash
# 在 macOS 上一键构建 FastDL（不改动 Windows 侧 node_modules）
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DST="${FASTDL_DIR:-$HOME/FastDL}"

echo "源目录: $SRC"
echo "构建目录: $DST"

mkdir -p "$DST"
rsync -a \
  --exclude node_modules --exclude out --exclude _shots --exclude .git \
  "$SRC"/ "$DST"/

cd "$DST"

if [ ! -d node_modules ] || [ ! -x node_modules/.bin/electron ]; then
  echo "→ 安装依赖（首次约 3-5 分钟）"
  npm install --no-audit --no-fund
fi

echo "→ 类型检查 + 构建前端"
npm run build

echo "→ 打包 macOS 应用（默认 arm64，Intel 用 --x64，双架构用 dist:mac:universal）"
ARCH="${1:-arm64}"
npx electron-builder --mac "--$ARCH"

echo
echo "✅ 完成，产物在: $DST/out/"
ls -lh "$DST/out" | grep -E "dmg|zip|mac" || true
