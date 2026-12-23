#Requires -Version 7.2
[CmdletBinding(DefaultParameterSetName='Serve')]
param(
  [Parameter(Mandatory, ParameterSetName='Setup')][switch]$Setup,
  [Parameter(Mandatory, ParameterSetName='Probe')][switch]$Probe
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '该入口依赖 Windows 用户加密。WSL 中请使用 Node.js 入口。' }
$entry = Join-Path $PSScriptRoot '../dist/zentao.cjs'
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw '未找到构建产物，请先在项目目录运行 pnpm build。' }
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$storeDir = Join-Path $env:LOCALAPPDATA 'zentao-mcp'
$profileFile = Join-Path $storeDir 'profile.dpapi'
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser

function Register-ZenTaoServer {
  $cmd = Get-Command codex.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { $exe = $cmd.Source }
  elseif (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
    $package = Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
    if ($package) { $exe = Join-Path $package.InstallLocation 'app/resources/codex.exe' }
  }
  if (-not $exe -or -not (Test-Path -LiteralPath $exe)) {
    Write-Warning '未找到 Codex CLI，请按照 README 中的手动配置步骤注册。'
    return
  }
  & $exe mcp get zentao *> $null
  if ($LASTEXITCODE -eq 0) {
    Write-Host 'Codex 已有 zentao 配置，已保留原配置。请核对其启动路径。'
    return
  }
  & $exe mcp add zentao -- pwsh.exe -NoProfile -NonInteractive -File $script:PSCommandPath
  if ($LASTEXITCODE -ne 0) { throw '未能注册 MCP。可按 README 手动配置。' }
  Write-Host '已注册 zentao，请重新打开 Codex 会话。'
}

$defaults = Join-Path $PSScriptRoot 'site.local.json'
if ($Setup -or $Probe) {
  if (Test-Path -LiteralPath $defaults) {
    $local = Get-Content -LiteralPath $defaults -Raw | ConvertFrom-Json
    $site = [string]$local.site
    $bug = [string]$local.bug
  } else {
    $site = (Read-Host '禅道根地址，含 /zentao 等安装路径').Trim()
    $bug = (Read-Host '有权查看的 Bug 编号').Trim()
  }
  if ($site -notmatch '^https?://' -or $bug -notmatch '^[1-9]\d*$') { throw '请检查站点和工单编号。' }
  $env:ZENTAO_BASE_URL = $site
  if ($Probe) {
    & $node $entry doctor $bug
    exit $LASTEXITCODE
  }
  Write-Host "将使用 $site 验证 Bug #$bug。请确认这是你所在团队的禅道。"
  $allowHttp = $site -match '^http://'
  if ($allowHttp) {
    Write-Warning 'HTTP 不加密传输凭据与工单。优先使用 HTTPS。只有确认公司允许且连接受保护时才继续。'
    if ((Read-Host '确认受保护的网络并允许 HTTP 请输入 HTTP，否则回车取消') -cne 'HTTP') { return }
  }
  $account = (Read-Host '禅道账号（登录名）').Trim()
  if (-not $account) { throw '需要提供账号以筛选指派给你的工单。' }
  $kind = (Read-Host '使用个人 Token 按回车，使用禅道密码输入 P').Trim()
  if ($kind -notin @('', 'P')) { throw '请输入 P 或直接回车。' }
  $prompt = if ($kind -eq 'P') { '禅道密码' } else { '禅道 API v1 Token' }
  $secure = Read-Host $prompt -AsSecureString
  if ($secure.Length -eq 0) { throw '未输入凭据。' }
  $config = @{
    site = $site
    account = $account
    passwordMode = ($kind -eq 'P')
    secret = [Net.NetworkCredential]::new('', $secure).Password
    allowHttp = $allowHttp
  }
  $secure.Dispose()
} else {
  if (-not (Test-Path -LiteralPath $profileFile)) { throw '本机尚未初始化，请先运行 setup.cmd。' }
  $encrypted = [IO.File]::ReadAllBytes($profileFile)
  $clear = [Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, $scope)
  $config = [Text.Encoding]::UTF8.GetString($clear) | ConvertFrom-Json
  [Array]::Clear($clear, 0, $clear.Length)
}

# Link aliases only apply to the site named in the local configuration.
$env:ZENTAO_LINK_ALIASES = $null
if (Test-Path -LiteralPath $defaults) {
  $local = Get-Content -LiteralPath $defaults -Raw | ConvertFrom-Json
  if (([string]$local.site).TrimEnd('/') -ceq $config.site.TrimEnd('/') -and $local.linkAliases) {
    $env:ZENTAO_LINK_ALIASES = $local.linkAliases -join ';'
  }
}
$env:ZENTAO_BASE_URL = $config.site
$env:ZENTAO_ACCOUNT = $config.account
$env:ZENTAO_ALLOW_HTTP = if ($config.allowHttp) { '1' } else { '0' }
$env:ZENTAO_TOKEN = $null
$env:ZENTAO_PASSWORD = $null
if ($config.passwordMode) { $env:ZENTAO_PASSWORD = $config.secret }
else { $env:ZENTAO_TOKEN = $config.secret }
try {
  if ($Setup) { & $node $entry check $bug }
  else { & $node $entry }
  $code = $LASTEXITCODE
} finally {
  $env:ZENTAO_TOKEN = $null
  $env:ZENTAO_PASSWORD = $null
}
if (-not $Setup) { exit $code }
if ($code -ne 0) { throw '验证失败，原有本机配置未更改。' }

$clear = [Text.Encoding]::UTF8.GetBytes(($config | ConvertTo-Json -Compress))
$encrypted = [Security.Cryptography.ProtectedData]::Protect($clear, $null, $scope)
[Array]::Clear($clear, 0, $clear.Length)
[void][IO.Directory]::CreateDirectory($storeDir)
[IO.File]::WriteAllBytes($profileFile, $encrypted)
Write-Host '验证成功，已使用当前 Windows 用户的 DPAPI 保存配置。'
if ((Read-Host '将只读工具注册到当前用户的 Codex？输入 Y 确认，直接回车跳过') -eq 'Y') {
  Register-ZenTaoServer
}
