#!/bin/bash
cd /tmp/reb8-78381
git checkout -q -b rb8-78381 upstream/main
git fetch prfork prep-metrics-pr1:refs/heads/pr-pm8 2>&1 | tail -1
pnpm install --frozen-lockfile 2>&1 | tail -1
echo "clean head: $(git rev-parse HEAD)"
echo "=== cherry-pick the 3 feature commits ==="
for C in 3ffbae871a7801918d98c4a7449f3e5652e29e5e c572e043a6d9637a99ea15c1e1871b2724e66c6d; do
  if git cherry-pick "$C" >/dev/null 2>&1; then echo "applied: ${C:0:10}"
  else
    echo "conflict ${C:0:10}: $(git diff --name-only --diff-filter=U|tr '\n' ' ')"
    # resolve run.ts: take ours + add prepStages
    git checkout --ours src/agents/embedded-agent-runner/run.ts 2>/dev/null
    python3 - <<'PY'
p="src/agents/embedded-agent-runner/run.ts"
import os
if os.path.exists(p):
    lines=open(p).read().split("\n"); out=[]; added=0
    for ln in lines:
        out.append(ln)
        if ln.rstrip().endswith("systemPromptReport: attempt.systemPromptReport,"):
            indent=ln[:len(ln)-len(ln.lstrip())]
            out.append(indent+"prepStages: attempt.prepStages,"); added+=1
    open(p,"w").write("\n".join(out)); print(f"added {added} prepStages")
PY
    # resolve test: take ours + re-add PR test
    git checkout --ours src/agents/embedded-agent-runner/run.empty-error-retry.test.ts 2>/dev/null
    git show c572e043a6d9637a99ea15c1e1871b2724e66c6d:src/agents/embedded-agent-runner/run.empty-error-retry.test.ts > /tmp/pr-pm-test.ts
    python3 - <<'PY'
import os
p="src/agents/embedded-agent-runner/run.empty-error-retry.test.ts"
src=open("/tmp/pr-pm-test.ts").read().split("\n")
start=None
for i,ln in enumerate(src):
    if 'it("propagates attempt prep stages to the run meta"' in ln: start=i; break
if start is not None:
    depth=0; end=None
    for i in range(start,len(src)):
        depth+=src[i].count("{")-src[i].count("}")
        if depth==0 and src[i].strip().startswith("});"): end=i; break
    block="\n".join(src[start:end+1])
    s=open(p).read(); idx=s.rfind("\n});\n")
    open(p,"w").write(s[:idx]+"\n"+block+s[idx+1:])
    print("re-added test case")
PY
    git add src/agents/embedded-agent-runner/run.ts src/agents/embedded-agent-runner/run.empty-error-retry.test.ts
    GIT_EDITOR=true git cherry-pick --continue >/dev/null 2>&1 && echo "applied(resolved): ${C:0:10}"
  fi
done
echo "=== export fix + test mock fix ==="
python3 - <<'PY'
p="src/agents/embedded-agent-runner/run/attempt-stage-timing.ts"
import os
if os.path.exists(p):
    s=open(p).read()
    if "type EmbeddedRunStageSummary = {" in s:
        s=s.replace("type EmbeddedRunStageSummary = {","export type EmbeddedRunStageSummary = {")
        open(p,"w").write(s); print("exported EmbeddedRunStageSummary")
PY
python3 - <<'PY'
p="src/agents/embedded-agent-runner/run.empty-error-retry.test.ts"
import os
if os.path.exists(p):
    s=open(p).read()
    old='stages: [{ name: "system-prompt", elapsedMs: 12, atMs: 12 }],'
    new='stages: [{ name: "system-prompt", durationMs: 12, elapsedMs: 12 }],'
    if old in s: s=s.replace(old,new); open(p,"w").write(s); print("fixed test mock")
PY
echo "=== bump budgets ==="
python3 - <<'PY'
p="scripts/plugin-sdk-surface-report.mjs"
s=open(p).read()
s=s.replace("MAX_PUBLIC_EXPORTS\", 10327","MAX_PUBLIC_EXPORTS\", 10328")
s=s.replace("MAX_PUBLIC_FUNCTION_EXPORTS\", 5184","MAX_PUBLIC_FUNCTION_EXPORTS\", 5185")
open(p,"w").write(s); print("budget bumped")
PY
echo "=== regen baseline + checks ==="
pnpm plugin-sdk:api:gen 2>&1 | tail -1
pnpm plugin-sdk:api:check 2>&1 | tail -1
pnpm plugin-sdk:surface:check 2>&1 | tail -3
echo "=== typecheck + tests ==="
pnpm check:test-types 2>&1 | grep -E "error TS" | grep -vE "provider-attribution|realtime.ts" | head || echo "(clean typecheck)"
pnpm exec vitest run src/agents/embedded-agent-runner/run.empty-error-retry.test.ts --reporter=dot 2>&1 | grep -E "Test Files|Tests " | head
echo "=== commit + push ==="
git add -A
git commit -q -m "fix(embedded-runner): export EmbeddedRunStageSummary + bump budgets for rebased head

Rebased onto current upstream/main (3cc05d590c). Export the module-private
EmbeddedRunStageSummary type so prep-stage meta fields can reference it.
Bumped surface budgets to 10328/5185. Refreshed plugin SDK API baseline."
echo "head: $(git rev-parse HEAD)"
git fetch prfork prep-metrics-pr1 2>&1 | tail -1
OLD=$(git rev-parse prfork/prep-metrics-pr1)
git push --force-with-lease=prep-metrics-pr1:$OLD prfork rb8-78381:prep-metrics-pr1 2>&1 | tail -3
