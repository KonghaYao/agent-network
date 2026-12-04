-- WeBots V2 · 首次初始化（仅在空数据卷上由 10-init-databases.sh 执行）
--
-- 角色/数据库固定为设计约定：
--   webots / webots_app、logto / logto、acd / acd
-- 密码通过 psql 变量传入，不落盘、不回显。
-- 本脚本不跨库授权；每个数据库只授予自己的 owner。

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- 角色
-- ---------------------------------------------------------------------------
SELECT format('CREATE ROLE webots_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'webots_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webots_app')
\gexec
ALTER ROLE webots_app PASSWORD :'webots_password';

-- Logto 会为每个 tenant 创建 logto_tenant_* 角色，因此 logto 需要 CREATEROLE
-- （不需要 SUPERUSER/CREATEDB；数据库已由本脚本创建）。
SELECT format('CREATE ROLE logto LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'logto_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'logto')
\gexec
ALTER ROLE logto CREATEROLE PASSWORD :'logto_password';

SELECT format('CREATE ROLE acd LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'acd_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'acd')
\gexec
ALTER ROLE acd PASSWORD :'acd_password';

-- ---------------------------------------------------------------------------
-- 数据库
-- ---------------------------------------------------------------------------
SELECT 'CREATE DATABASE webots OWNER webots_app ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'webots')
\gexec
REVOKE ALL ON DATABASE webots FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE webots TO webots_app;

SELECT 'CREATE DATABASE logto OWNER logto ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'logto')
\gexec
-- Logto 会为每个 tenant 创建 logto_tenant_* 角色；这些角色依赖 PUBLIC 的
-- CONNECT，因此不要 revoke。表级权限仍由 Logto alteration 控制。
GRANT CONNECT, TEMPORARY ON DATABASE logto TO logto;

SELECT 'CREATE DATABASE acd OWNER acd ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'acd')
\gexec
REVOKE ALL ON DATABASE acd FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE acd TO acd;

-- ---------------------------------------------------------------------------
-- webots：设计约定使用 schema webots，角色 webots_app 为 owner
-- ---------------------------------------------------------------------------
\connect webots
ALTER SCHEMA public OWNER TO webots_app;
GRANT ALL ON SCHEMA public TO webots_app;

CREATE SCHEMA IF NOT EXISTS webots AUTHORIZATION webots_app;
GRANT ALL ON SCHEMA webots TO webots_app;
ALTER ROLE webots_app IN DATABASE webots SET search_path = webots, public;

-- ---------------------------------------------------------------------------
-- logto：Logto 迁移在 public schema
-- ---------------------------------------------------------------------------
\connect logto
ALTER SCHEMA public OWNER TO logto;
GRANT ALL ON SCHEMA public TO logto;

-- ---------------------------------------------------------------------------
-- acd：ACD 迁移在 public schema；pg_trgm 为设计必需扩展
-- ---------------------------------------------------------------------------
\connect acd
ALTER SCHEMA public OWNER TO acd;
GRANT ALL ON SCHEMA public TO acd;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
