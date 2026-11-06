function Read-QQPrivateJson {
    param([Parameter(Mandatory=$true)][string]$LiteralPath)
    try {
        $taskJsonText=[IO.File]::ReadAllText($LiteralPath,[Text.Encoding]::UTF8).TrimStart([char]0xFEFF)
        return ($taskJsonText | ConvertFrom-Json -ErrorAction Stop)
    } catch {
        # ConvertFrom-Json can include the entire input in its ErrorRecord.
        # Never relay that record when parsing a configuration containing tokens.
        throw 'Unable to read a bridge JSON configuration. Its contents are withheld; check the file locally.'
    }
}
