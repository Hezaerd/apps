# @hezaerd/workers-test

A `bun test` preload for the Worker apps. It provides `cloudflare:workers` and loads `.sql` files as
text, so tests can import Durable Object modules directly.

```toml
# bunfig.toml
[test]
preload = ["@hezaerd/workers-test"]
```
