#!/usr/bin/env bash
# Compile against the target Run distribution without bundling its dependencies.
set -euo pipefail
if [[ $# -ne 4 ]]; then
  echo "Usage: bash build.sh job-priority|job-locks camunda7|operaton RUN_CORE_JAR OUTPUT_DIRECTORY" >&2
  exit 2
fi
module="$1"
case "$module" in
  job-priority) entry=io.enterpriseglue.priority.PriorityExtension ;;
  job-locks) entry=io.enterpriseglue.locks.JobLocksExtension ;;
  *) echo "Unsupported module" >&2; exit 2 ;;
esac
shift
sourceFile="${entry##*.}.java"
case "$1" in
  camunda7) engine=camunda; jersey=autoconfigure.jersey ;;
  operaton) engine=operaton; jersey=jersey.autoconfigure ;;
  *) echo "Unsupported runtime" >&2; exit 2 ;;
esac
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
classes="$work/classes"
mkdir -p "$classes/META-INF/spring" "$work/lib" "$3"
unzip -qj "$2" 'BOOT-INF/lib/*.jar' -d "$work/lib"
# Boot 4 moved ResourceConfigCustomizer. The engine APIs differ only by namespace.
sed -e "s/^import org.camunda\./import org.$engine./" \
    -e "s/^import org.springframework.boot.autoconfigure.jersey\./import org.springframework.boot.$jersey./" \
    "$here/$module/$sourceFile" > "$work/$sourceFile"
javac --release 17 -proc:none -cp "$work/lib/*" -d "$classes" "$work/$sourceFile"
echo "$entry" > "$classes/META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports"
jar --create --file "$3/eg-$module-$1.jar" -C "$classes" .
