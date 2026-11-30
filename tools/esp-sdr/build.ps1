$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Visual Studio C++ build tools not found.' }
Import-Module (Join-Path $vs 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
cl.exe /nologo /std:c++20 /EHsc /O2 /MT /arch:AVX2 esp_sdr.cpp ..\rsp1-direct\native_dsp.cpp /Fe:esp_sdr.exe /link setupapi.lib advapi32.lib winusb.lib
if ($LASTEXITCODE -ne 0) { throw "ESP-SDR build failed ($LASTEXITCODE)." }
