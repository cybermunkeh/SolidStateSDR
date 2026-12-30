$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Visual Studio C++ build tools not found.' }
$devShell = Join-Path $vs 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll'
Import-Module $devShell
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
$api = 'C:\Program Files\SDRplay\API'
# Display and relative probe measurements share the optimized FFT.
cl.exe /nologo /std:c++20 /EHsc /O2 /GL /fp:fast /arch:AVX2 /I"$api\inc" rsp1_direct.cpp native_dsp.cpp /link /LTCG /LIBPATH:"$api\x64" sdrplay_api.lib /OUT:rsp1_direct.exe
if ($LASTEXITCODE -ne 0) { throw "Native helper build failed ($LASTEXITCODE)." }
Copy-Item -LiteralPath "$api\x64\sdrplay_api.dll" -Destination '.\sdrplay_api.dll' -Force
