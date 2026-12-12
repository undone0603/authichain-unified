# Isolated AgentZ replay broker

Separate service and trust boundary. AgentZ receives only an HTTPS broker URL and revocable runtime token; it never receives DATABASE_URL or the owner private key. The broker pins the owner's Ed25519 public key and uses a dedicated Postgres database. Its DB login receives EXECUTE only on consume_delegation_once. A different owner-control-plane credential publishes signed revocation snapshots; its DB login receives EXECUTE only on publish_revocations.

Apply docs/security/agentz-replay-store/schema.sql only to a separately provisioned database after creating the three roles in that file. Enforce TLS, network allowlisting, secret rotation, backups/restore and no public Postgres ingress. Do not reuse AgentZ/Supabase credentials. Missing configuration, auth failure, DB outage or ambiguous response is a hard deny. No local fallback or automatic HTTP retry. Deploy independently; this change does not deploy it.

Runtime variables: AGENTZ_REPLAY_RUNTIME_TOKEN, AGENTZ_OWNER_PUBLIC_KEY, DATABASE_URL. Admin variable: AGENTZ_REPLAY_ADMIN_TOKEN.
