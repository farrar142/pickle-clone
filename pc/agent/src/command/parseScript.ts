// 실행할 바로 그 PowerShell 에서 구문 나무를 만든다(명세 08 §8). 실행하지 않는다.
// 아는 마디만 옮겨 적고 나머지는 `other` 로 적는다: 판정은 `classify.ts` 가 한다.

/** 분류와 실행이 함께 쓰는 설정: 모듈 자동 로드를 끄고 시스템 모듈만 본다. */
export const lockedSettings = (modules: readonly string[]): string => `
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$OutputEncoding = [Console]::OutputEncoding
$env:PSModulePath = "$PSHOME\\Modules"
$PSModuleAutoLoadingPreference = 'None'
${modules.map((m) => `Microsoft.PowerShell.Core\\Import-Module -Name "$PSHOME\\Modules\\${m}" -ErrorAction SilentlyContinue`).join('\n')}
`;

/** 표준 입력의 base64(UTF-8) 한 줄이 명령 하나다. */
const decode = (base64: string): string => `[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(${base64}))`;
export const READ_COMMAND = `$text = ${decode('[Console]::In.ReadToEnd().Trim()')}`;

export const PARSE_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$PSModuleAutoLoadingPreference = 'None'
Microsoft.PowerShell.Core\\Import-Module -Name "$PSHOME\\Modules\\Microsoft.PowerShell.Utility"

function Name-Of($node) { $node.GetType().Name }
function Other($node) { @{ t = 'other'; type = (Name-Of $node) } }

function Arg-Of($node) {
  switch (Name-Of $node) {
    'StringConstantExpressionAst' { return @{ t = 'str'; v = [string]$node.Value; quoted = ([string]$node.StringConstantType -ne 'BareWord') } }
    'ConstantExpressionAst' { return @{ t = 'num'; v = [string]$node.Extent.Text } }
    'VariableExpressionAst' {
      $v = [string]$node.VariablePath.UserPath
      if (-not $node.Splatted -and @('true', 'false', 'null') -contains $v) { return @{ t = 'const'; v = $v.ToLowerInvariant() } }
      return Other $node
    }
    'CommandParameterAst' {
      $p = @{ t = 'param'; name = [string]$node.ParameterName }
      if ($null -ne $node.Argument) { $p.value = Arg-Of $node.Argument }
      return $p
    }
    'ArrayLiteralAst' { return @{ t = 'list'; items = @($node.Elements | ForEach-Object { Arg-Of $_ }) } }
    default { return Other $node }
  }
}

function Redirect-Of($r) {
  if ((Name-Of $r) -eq 'FileRedirectionAst') { return @{ t = 'file'; target = (Arg-Of $r.Location); append = [bool]$r.Append } }
  return @{ t = 'merge' }
}

function Element-Of($e) {
  switch (Name-Of $e) {
    'CommandAst' {
      $first = $e.CommandElements[0]
      $name = $null
      if ((Name-Of $first) -eq 'StringConstantExpressionAst' -and [string]$first.StringConstantType -eq 'BareWord') { $name = [string]$first.Value }
      $op = 'other'
      if ([string]$e.InvocationOperator -eq 'Unknown') { $op = 'none' }
      return @{
        t = 'command'; op = $op; name = $name
        start = $first.Extent.StartOffset; end = $first.Extent.EndOffset
        args = @($e.CommandElements | Microsoft.PowerShell.Core\\ForEach-Object -Begin { $i = 0 } -Process { if ($i++ -gt 0) { Arg-Of $_ } })
        redirects = @($e.Redirections | ForEach-Object { Redirect-Of $_ })
      }
    }
    'CommandExpressionAst' { return @{ t = 'value'; value = (Arg-Of $e.Expression); redirects = @($e.Redirections | ForEach-Object { Redirect-Of $_ }) } }
    default { return Other $e }
  }
}

# 줄마다 명령 하나를 갈라 JSON 한 줄로 답한다.
while ($null -ne ($line = [Console]::In.ReadLine())) {
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput(${decode('$line')}, [ref]$tokens, [ref]$errors)
$statements = @()
if ($null -ne $ast.ParamBlock -or $null -ne $ast.BeginBlock -or $null -ne $ast.ProcessBlock -or $null -ne $ast.DynamicParamBlock -or $null -ne $ast.ScriptRequirements -or $ast.UsingStatements.Count -gt 0) {
  $statements += @{ t = 'other'; type = 'block' }
}
if ($null -ne $ast.PSObject.Properties['CleanBlock'] -and $null -ne $ast.CleanBlock) { $statements += @{ t = 'other'; type = 'block' } }
if ($null -ne $ast.EndBlock) {
  if ($ast.EndBlock.Traps.Count -gt 0) { $statements += @{ t = 'other'; type = 'trap' } }
  foreach ($s in $ast.EndBlock.Statements) {
    $background = $null -ne $s.PSObject.Properties['Background'] -and [bool]$s.Background
    if ((Name-Of $s) -eq 'PipelineAst' -and -not $background) {
      $statements += @{ t = 'pipeline'; elements = @($s.PipelineElements | ForEach-Object { Element-Of $_ }) }
    } else {
      $statements += Other $s
    }
  }
}
# \`--%\` 뒤는 PowerShell 이 가르지 않고 프로그램에 넘긴다.
if (@($tokens | Where-Object { $_.Text -eq '--%' }).Count -gt 0) { $statements += @{ t = 'other'; type = 'verbatim' } }

$literals = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.StringConstantExpressionAst] -or $n -is [System.Management.Automation.Language.ExpandableStringExpressionAst] }, $true) | ForEach-Object { [string]$_.Value })

$result = @{ errors = @($errors).Count; statements = @($statements); literals = @($literals) }
[Console]::Out.WriteLine((Microsoft.PowerShell.Utility\\ConvertTo-Json -InputObject $result -Depth 30 -Compress))
}
`;
