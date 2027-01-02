#!/usr/bin/env bash
# PreToolUse (Bash): una suite seguida de `; echo $?`, `| tail` o `&` acaba con el código de lo que
# va detrás, y el aviso de una tarea en segundo plano dice «exit code 0» con la suite en rojo. Pasó en
# la #870: un test fallido, 170 sin ejecutar y dos commits encima. Rechaza esa forma.
#
# Vale lo que conserva el código: nada detrás, `&&`, un pipe con `pipefail` o un `exit` propio al
# final (`r=$?; …; exit $r`). Es una heurística para hábitos del agente, no una frontera.
source "$(dirname "${BASH_SOURCE[0]}")/strip-command.sh"
command="$(jq -r '.tool_input.command // empty' | strip_command)"

COMMAND="$command" perl -e '
  my $c = $ENV{COMMAND};
  $c =~ s/\\\n/ /g;      # a continued line is one command
  $c =~ s/\d*>&\d+|&>>?//g; # redirections are not separators
  my $suite = qr/\bbun\s+run\s+(?:gate|test:all|test:e2e\S*)(?=\s|[;|&)]|$)|\bplaywright\s+test\b/;
  exit 0 unless $c =~ $suite;
  my ($before, $rest) = (substr($c, 0, $-[0]), substr($c, $+[0]));
  # Asking for its options is not running it.
  exit 0 if $rest =~ /^[^;|&\n]*--(?:help|list|version)\b/;
  # An `exit` that runs, not the word in an `echo exit $?`.
  exit 0 if $rest =~ /[;&|\n({]\s*exit\b(?!\s+0\b)/;
  my $pipefail = $before =~ /pipefail/;
  while ($rest =~ /(\|\||&&|[;|&\n])/g) {
    my ($sep, $after) = ($1, substr($rest, pos $rest));
    next if $sep eq "&&" or ($sep eq "|" and $pipefail);
    next if $sep =~ /^[;\n]$/ and $after !~ /\S/;
    exit 1;
  }
  exit 0;
' && exit 0

echo "Lo que va detrás de la suite tapa su código de salida: un fallo pasaría por bueno. Lánzala sola (\`bun run gate\` y \`bun run test:e2e:final\` ya resumen) o encadena con \`&&\`. Para recortar la salida: \`set -o pipefail; <suite> | tail\`." >&2
exit 2
