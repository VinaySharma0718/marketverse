@echo off
rem Builds the MERIDIAN engine with Visual Studio Build Tools (MSVC). Output: engine\build\
setlocal
set VSDEV="C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if not exist %VSDEV% set VSDEV="C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
call %VSDEV% >nul || exit /b 1
cd /d "%~dp0"
if not exist build mkdir build
set FLAGS=/nologo /O2 /std:c++17 /EHsc /W4 /permissive- /DNDEBUG /Iinclude
cl %FLAGS% src\main.cpp /Fe:build\meridian.exe /Fo:build\ psapi.lib || exit /b 1
cl %FLAGS% tests\test_engine.cpp /Fe:build\meridian_tests.exe /Fo:build\ psapi.lib || exit /b 1
echo Built engine\build\meridian.exe and engine\build\meridian_tests.exe
