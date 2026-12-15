# Validates a locally entered key before offering to apply it with the tested model.
$ErrorActionPreference = 'Stop'
$model = 'gpt-6-luna'
$secureKey = Read-Host 'Pega la clave de OpenAI' -AsSecureString
$buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)

try {
    $apiKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer).Trim()
    if ($apiKey -notmatch '^sk-[A-Za-z0-9_-]+$') {
        Write-Output 'No parece una clave de la API completa.'
        return
    }
    $body = @{
        model = $model
        input = @(@{ role = 'user'; content = 'Reply only OK.' })
        instructions = 'This is a technical smoke test. Reply only OK.'
        store = $false
        max_output_tokens = 900
        tools = @()
    } | ConvertTo-Json -Depth 5 -Compress

    try {
        $result = Invoke-RestMethod -Uri 'https://api.openai.com/v1/responses' -Method Post -Headers @{ Authorization = "Bearer $apiKey" } -ContentType 'application/json; charset=utf-8' -Body $body -TimeoutSec 50
    } catch {
        $failure = $_
        if ($failure.Exception.Response) {
            Write-Output "HTTP $([int]$failure.Exception.Response.StatusCode)"
        } else {
            Write-Output 'No se pudo conectar con OpenAI.'
        }
        try {
            $details = ($failure.ErrorDetails.Message | ConvertFrom-Json).error
            foreach ($field in 'code', 'type', 'param') {
                $value = [string]$details.$field
                if ($value -match '^[a-z_][a-z0-9_.]{0,79}$') {
                    Write-Output "$($field): $value"
                }
            }
        } catch { }
        return
    }

    $answer = $result.output | Where-Object type -eq 'message' | ForEach-Object { $_.content } |
        Where-Object { $_.type -eq 'output_text' -and $_.text }
    if ($result.status -ne 'completed' -or !$answer) {
        Write-Output 'OpenAI acepto el pedido, pero no devolvio una respuesta completa.'
        return
    }

    Write-Output "OK: OpenAI respondio con $model."
    if ((Read-Host 'Aplicar la clave y el modelo en SelimSystem de produccion? Escribi SI') -eq 'SI') {
        @("OPENAI_API_KEY=$apiKey", "SECRETARY_CHAT_MODEL=$model") | flyctl secrets import -a selimsystem
        if ($LASTEXITCODE -ne 0) { throw 'Fly.io no pudo aplicar la configuracion.' }
    }
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer)
    Remove-Variable apiKey, secureKey -ErrorAction SilentlyContinue
}
