@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo 未检测到 Node.js。请先安装 Node.js 20 LTS 或更高版本（https://nodejs.org/），安装完成后重新双击本脚本；或联系技术同事协助安装。
  if not "%EDA_NO_PAUSE%"=="1" pause
  exit /b 1
)

set "NODE_MAJOR="
for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]" 2^>nul') do set "NODE_MAJOR=%%v"
set /a NODE_MAJOR_NUM=NODE_MAJOR 2>nul
if errorlevel 1 (
  echo 未检测到可用的 Node.js。请先安装 Node.js 20 LTS 或更高版本（https://nodejs.org/），安装完成后重新双击本脚本；或联系技术同事协助安装。
  if not "%EDA_NO_PAUSE%"=="1" pause
  exit /b 1
)
if %NODE_MAJOR_NUM% LSS 20 (
  echo 当前 Node.js 版本过低。请安装 Node.js 20 LTS 或更高版本（https://nodejs.org/），安装完成后重新双击本脚本；或联系技术同事协助安装。
  if not "%EDA_NO_PAUSE%"=="1" pause
  exit /b 1
)

if not exist "dist\index.html" (
  echo 未找到构建产物，请使用发布包，或在开发机运行 npm ci ^&^& npm run build 后再启动。
  if not "%EDA_NO_PAUSE%"=="1" pause
  exit /b 1
)

node server\launch.mjs %*
if errorlevel 1 (
  if not "%EDA_NO_PAUSE%"=="1" pause
  exit /b 1
)
endlocal
