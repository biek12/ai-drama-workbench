[CmdletBinding()]
param(
    [string]$SettingsPath = (Join-Path $PSScriptRoot '.data/remote-runtime.local'),
    [string]$BinaryPath = (Join-Path $PSScriptRoot 'server/ginadmin.exe'),
    [ValidateRange(1024, 65535)]
    [int]$Port = 8040,
    [string]$DramaCacheSeeds = $env:GINADMIN_DRAMA_CACHE_SEEDS,
    [ValidateSet('local', 'oss')]
    [string]$AssetStorage = $(if ($env:GINADMIN_ASSET_STORAGE) { $env:GINADMIN_ASSET_STORAGE } else { 'local' })
)

$ErrorActionPreference = 'Stop'
$settings = Import-Clixml -LiteralPath $SettingsPath
$serverDirectory = Join-Path $PSScriptRoot 'server'
$frontend = Join-Path $PSScriptRoot 'web/dist'
$binary = $BinaryPath
if (!(Test-Path -LiteralPath $binary) -or !(Test-Path -LiteralPath (Join-Path $frontend 'index.html'))) {
    throw '请先构建后端 ginadmin.exe 和前端 web/dist。'
}
$binary = (Resolve-Path -LiteralPath $binary).Path
$configs = 'dev'
if ($Port -ne 8040) {
    $overrideName = "remote-listen-$Port.toml"
    $override = Join-Path $PSScriptRoot ".data/$overrideName"
    @('[General.HTTP]', ('Addr = "127.0.0.1:{0}"' -f $Port)) | Set-Content -LiteralPath $override -Encoding utf8
    $configs += ",../../.data/$overrideName"
}

$serviceEnv = @{
    GINADMIN_ROOT_PHONE = $settings.RootPhone
    GINADMIN_ROOT_PASSWORD_HASH = $settings.RootPasswordHash
    GINADMIN_AUTH_KEY = $settings.AuthKey
    GINADMIN_ORIGIN = "http://127.0.0.1:$Port"
    GINADMIN_ASSET_STORAGE = $AssetStorage
    GINADMIN_DRAMA_CACHE_SEEDS = if ($DramaCacheSeeds) { (Resolve-Path -LiteralPath $DramaCacheSeeds).Path } else { $null }
    GINADMIN_POSTGRES_DSN = $settings.PostgresDsn
    GINADMIN_REDIS_ADDR = $settings.RedisAddress
    GINADMIN_REDIS_DB = $settings.RedisDb
    GINADMIN_REDIS_PASSWORD = $settings.RedisPassword
}
$previous = @{}
Push-Location -LiteralPath $serverDirectory
try {
    foreach ($entry in $serviceEnv.GetEnumerator()) {
        $previous[$entry.Key] = [Environment]::GetEnvironmentVariable($entry.Key, 'Process')
        $value = $entry.Value
        if ($value -is [Security.SecureString]) {
            $value = [Net.NetworkCredential]::new('', $value).Password
        }
        [Environment]::SetEnvironmentVariable($entry.Key, [string]$value, 'Process')
    }

    $postgresUri = $null
    if (![Uri]::TryCreate($env:GINADMIN_POSTGRES_DSN, [UriKind]::Absolute, [ref]$postgresUri) -or
        $postgresUri.Scheme -notin @('postgres', 'postgresql') -or
        !$postgresUri.Host -or $postgresUri.AbsolutePath.Trim('/') -eq '') {
        throw '远端配置缺少有效的 PostgreSQL 数据库地址，请检查 remote-runtime.local。'
    }
    $schemaMatch = [regex]::Match($postgresUri.Query, '(?:^\?|&)search_path=([^&]+)')
    $schema = [Uri]::UnescapeDataString($schemaMatch.Groups[1].Value)
    if ([string]::IsNullOrWhiteSpace($schema) -or [string]::IsNullOrWhiteSpace($env:GINADMIN_REDIS_ADDR) -or
        [string]::IsNullOrWhiteSpace($env:GINADMIN_REDIS_DB)) {
        throw '远端配置缺少 PostgreSQL schema 或 Redis 地址及库号，请检查 remote-runtime.local。'
    }

    $database = [Uri]::UnescapeDataString($postgresUri.AbsolutePath.Trim('/'))
    Write-Host "启动本机服务 127.0.0.1:$Port · PostgreSQL $database / $schema · Redis DB $env:GINADMIN_REDIS_DB"
    & $binary start -c $configs -s $frontend
    if ($LASTEXITCODE -ne 0) {
        throw "管理端退出，状态码 $LASTEXITCODE"
    }
} finally {
    foreach ($entry in $previous.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
    }
    Pop-Location
}
