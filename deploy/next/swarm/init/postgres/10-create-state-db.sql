-- Second database for the Peri Swarm state store.
--
-- The image creates POSTGRES_DB (peri_session). The gateway requires the Swarm
-- state schema in a different database on the same instance; pointing
-- PERI_SWARM_STATE_STORE at peri_session is refused at startup.
--
-- Runs only on an empty data directory (docker-entrypoint-initdb.d); the guard
-- keeps a manual re-run safe.
SELECT 'CREATE DATABASE peri_swarm_state'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'peri_swarm_state')
\gexec
