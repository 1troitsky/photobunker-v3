# When this checkout owns the original pb3-local stack, operate on its existing
# containers. Never use the portable runner's credentials with its volumes.
original_config="$ROOT/infra/garage/.local/compose.yml"
if [[ -f "$original_config" ]]; then
  original_dc=(docker compose -p pb3-local --env-file "${original_config%/*}/.env" -f "$original_config")
  for service in postgres garage api web; do
    [[ -n "$("${original_dc[@]}" ps -aq "$service")" ]] || {
      echo "Missing original pb3-local container: $service" >&2
      exit 1
    }
  done
fi
