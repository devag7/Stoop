# Releasing

Two artefacts ship from this repository, on different cadences and for
different reasons.

## The container image — every push to `main`

`ghcr.io/devag7/sprintwire`, built for amd64 and arm64 on their own runners,
stitched into one multi-arch tag, then smoke-tested by booting it against a
real Postgres, Valkey and MinIO and asserting `/api/health` reports all three
reachable.

Nothing to do. An image is addressed by digest, so an extra one costs nothing
and the smoke test is the only thing that has ever caught a startup bug.

## The MCP bridge — on a `v*` tag

`@sprintwire/mcp` on npm. Tags only, because npm is a public namespace where
every publish is permanent and a version can never be reused: it moves when
somebody decides a version is a release, not when a commit lands.

```bash
# 1. Bump the version in the same commit as the tag.
#    The workflow refuses a tag that disagrees with package.json.
$EDITOR apps/mcp/package.json

git commit -am "release: @sprintwire/mcp 0.2.0"
git tag v0.2.0
git push && git push --tags
```

The `npm` job then builds, checks the registry (a re-run of an already-published
version skips rather than failing the release), and publishes with provenance.

### One-time setup on npmjs.com

The workflow carries **no npm token**. It uses Trusted Publishing: GitHub mints
a short-lived OIDC identity, npm exchanges it for a credential scoped to this
one publish. There is no secret in this repository to leak, rotate, or forget
to rotate — which is the whole reason to prefer it over `NPM_TOKEN`.

It needs to be told which workflow to trust, once:

1. npmjs.com → `@sprintwire/mcp` → **Settings** → **Trusted Publisher**
2. Publisher: **GitHub Actions**
3. Organization or user: `devag7`, repository: `sprintwire`
4. Workflow filename: `release.yml`
5. Environment: leave empty

Until that exists the `npm` job fails loudly rather than falling back to
anything — which is the correct behaviour for a publishing step, and why it is
worth checking after the first tagged release rather than assuming.

## Versioning

The image tracks commits; the npm package tracks releases. They are not the
same number and are not meant to be. `apps/mcp/package.json` is the only place
the package's version lives.
