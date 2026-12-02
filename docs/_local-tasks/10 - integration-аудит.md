Проведи независимый security/integration-аудит PhotoBunker v3 по инструкции docs/audits/P2-MATRIX-INDEPENDENT-LOCAL-ACCEPTANCE-TASK-20261111.md из ветки qa/p2-matrix-stack-audit-20261111 (PR #76).

Проверяемый продукт: PR #75, точный SHA e39b619dc9ec36eefc9ac322367e2d4348a1508e.

Приоритет — полноценный обмен между двумя настоящими PB3-аккаунтами через Matrix, восстановление после перезагрузки, ротация Recovery Key, отзыв устройств и гонки прав доступа. Не повторяй механически уже успешные CI-тесты.

Сохрани независимый отчёт с результатами PASS / FAIL / BLOCKED / NOT TESTED и обезличенными доказательствами в отдельном QA-only Draft PR. main не изменять, merge/deploy не выполнять. Исправления продукта — только отдельным Draft PR.