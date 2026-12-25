# يسجّل برنامج سحب المربع بـ Task Scheduler حتى يشتغل كل دقيقتين، حتى بدون ما أحد يسجل دخول.
# شغّله مرة وحدة: كليك يمين على PowerShell > Run as administrator، وبعدين:
#   powershell -ExecutionPolicy Bypass -File "D:\MurabbaAgent\install-task.ps1"
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $Here 'murabba-agent.ps1'
if (-not (Test-Path (Join-Path $Here 'config.json'))) { Write-Host 'ماكو config.json: انسخ config.example.json باسم config.json واكتب الإعدادات أول.'; exit 1 }
$tr = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $script + '"'
schtasks.exe /Create /TN 'MurabbaAgent' /SC MINUTE /MO 2 /RU SYSTEM /RL HIGHEST /TR $tr /F
Write-Host 'تم. أول دورة تبدي هسه (أول مرة ترفع كل القاعدة وتاخذ وقت أطول).'
schtasks.exe /Run /TN 'MurabbaAgent'
