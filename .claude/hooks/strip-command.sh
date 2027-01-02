#!/usr/bin/env bash
# Lo que un comando de Bash ejecuta, sin el cuerpo de los heredocs (hasta su terminador, inclusive)
# ni el texto entre comillas: nombrar `pnpm` en un fichero que se escribe o en un `grep` no es
# ejecutarlo. Lo comparten los hooks que miran qué se lanza.
strip_command() {
  perl -ne '
    if ($in_here) { $in_here = 0 if /^\s*\Q$delim\E\s*$/; next }
    if (/<<(-?)(?!<)\s*["\x27]?([A-Za-z_][A-Za-z0-9_]*)/) { $delim = $2; $in_here = 1 }
    print;
  ' | perl -0777 -pe 's/\x27[^\x27]*\x27//g; s/"(?:[^"\\]|\\.)*"//gs'
}
