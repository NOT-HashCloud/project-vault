@echo off
setlocal
cd /d "%~dp0"
echo === Building ProjectVault.exe v1.3.0 (Release) ===

taskkill /F /IM ProjectVault.exe >nul 2>&1
taskkill /F /IM project-vault.exe >nul 2>&1

cd src-tauri
cargo build --release
if errorlevel 1 (
    echo.
    echo [ERROR] Build failed. Pause antivirus for 15m and re-run build_exe.bat.
    pause
    exit /b 1
)

copy /Y "target\release\project-vault.exe" "..\ProjectVault.exe" >nul
cd ..
echo.
echo [OK] Built "%CD%\ProjectVault.exe"
pause