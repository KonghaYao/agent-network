W11 stream-resume evidence note
================================
run: 298ad44d-dcce-4f90-959f-1a2e46f2cf5e
submit: 202 (2026-12-05 16:07 UTC)
forced recreate: `docker compose ... up -d --force-recreate --no-deps --wait app`
  The compose progress is written to stderr; the script's `execFileSync` captured
  only stdout, so the "app was force-recreated" check is falsely false in
  resume.json. `container-after-resume.txt` shows the new container StartedAt
  and the run below succeeded after the restart.
final: succeeded, 7 model calls, 10 tool calls, task_ids [], file_refs
  [abc7e346-4023-409c-bd28-bbfd6cdd2818, 6b81e47a-71d4-495b-beff-f9dd3d68f72b].
The false check is a harness-output bug, not a product result; it is not
counted as PASS for any sub-check and is disclosed here.
