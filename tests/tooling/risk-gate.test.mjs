import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const normalizeWorkflow = text => text.replaceAll('\r\n', '\n');

function workflowFixture(text) {
  const yaml = normalizeWorkflow(text);
  const script = yaml.split('          script: |\n')[1].split('\n').map(l => l.slice(12)).join('\n');
  return {yaml, script};
}
const {yaml, script} = workflowFixture(readFileSync(new URL('../../.github/workflows/auto-merge-low-risk.yml', import.meta.url), 'utf8'));
const relayYaml = normalizeWorkflow(readFileSync(new URL('../../.github/workflows/auto-merge-pr-events.yml', import.meta.url), 'utf8'));
const execute = new (Object.getPrototypeOf(async function () {}).constructor)('github', 'context', 'core', 'setTimeout', script);
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const repository = 'luminari-gurus/tactics-guru-v2';
const relayPath = '.github/workflows/auto-merge-pr-events.yml';
const body = (sha = A, level = 'low') => `<!-- tactics-guru-pr-risk -->\n<!-- tactics-guru-pr-risk:v1 head=${sha} level=${level} -->\nRisk: ${level}\nEvidence: tests passed.\n`;
test('workflow fixtures interpret LF and CRLF identically', () => {
  assert.deepEqual(workflowFixture(yaml), workflowFixture(yaml.replaceAll('\n', '\r\n')));
  assert.equal(normalizeWorkflow(relayYaml.replaceAll('\n', '\r\n')), relayYaml);
});
function fixture() {
  const s = {
    pr: {number: 7, base: {ref: 'main', repo: {default_branch: 'main'}}, state: 'open', merged: false, draft: false, head: {ref: 'feature', sha: A, repo: {full_name: repository}}, user: {login: 'author'}, labels: [{name: 'risk:low'}, {name: 'bug'}], body: ''},
    comments: [{id: 9, node_id: 'COMMENT_9', user: {login: 'assessor'}, updated_at: '2026-11-05T12:00:00Z', body: body()}],
    events: [{id: 10, event: 'labeled', label: {name: 'risk:low'}, actor: {login: 'labeler'}}],
    roles: {author: 'maintain', assessor: 'admin', labeler: 'maintain'},
    history: {pageCount: 0, nodes: []},
    runs: [{id: 11, created_at: '2026-11-05T12:00:00Z', head_sha: A, event: 'pull_request', status: 'completed', conclusion: 'success', run_number: 1, run_attempt: 1, pull_requests: [{number: 7, base: {ref: 'main'}}]}],
    jobs: [{name: 'verify', status: 'completed', conclusion: 'success'}], reviews: [],
    merges: [], calls: [], hooks: {}, editor: null, lastEditedAt: null, closes: [], warnings: [], issues: {}, referencePages: [[]], delays: [],
    context: {repo: {owner: 'luminari-gurus', repo: 'tactics-guru-v2'}}
  };
  const api = (name, fn) => async args => {
    s.calls.push({name, args});
    await s.hooks[name]?.(args, s.calls.filter(c => c.name === name).length);
    return {data: structuredClone(await fn(args))};
  };
  const github = {rest: {
    repos: {
      getCollaboratorPermissionLevel: api('permission', a => ({role_name: s.roles[a.username] ?? 'read'}))
    },
    pulls: {
      get: api('pr', () => s.pr), listReviews: api('reviews', () => s.reviews),
      list: api('listPRs', a => {
        assert.equal(a.state, 'open');
        assert.equal(a.head, `luminari-gurus:${s.context.payload.workflow_run.head_branch}`);
        return [s.pr];
      }),
      merge: api('merge', a => {
        if (a.sha !== s.pr.head.sha) throw Object.assign(new Error('Head changed'), {status: 409});
        s.merges.push(a); return {merged: true};
      })
    },
    issues: {
      getLabel: api('getLabel', () => ({name: 'risk:pending'})), createLabel: api('createLabel', () => ({name: 'risk:pending'})),
      listComments: api('comments', () => s.comments), listEvents: api('events', () => s.events),
      get: api('issueGet', a => s.issues[a.issue_number] ?? {number: a.issue_number, state: 'open'}),
      update: api('issueUpdate', a => {
        s.closes.push(a);
        const issue = s.issues[a.issue_number] ??= {number: a.issue_number, state: 'open'};
        issue.state = a.state;
        return issue;
      }),
      addLabels: api('add', a => { for (const name of a.labels) if (!s.pr.labels.some(l => l.name === name)) s.pr.labels.push({name}); return s.pr.labels; }),
      removeLabel: api('remove', a => { s.pr.labels = s.pr.labels.filter(l => l.name !== a.name); return s.pr.labels; })
    },
    actions: {
      listWorkflowRuns: api('runs', a => {assert.equal(a.workflow_id, 'pr-verification.yml'); assert.equal(a.event, 'pull_request'); return s.runs;}),
      listJobsForWorkflowRun: api('jobs', a => {assert.equal(a.filter, 'latest'); return s.jobs;})
    }
  }, graphql: async (_query, args) => {
    if (_query.includes('BASE_REF_CHANGED_EVENT')) {
      assert.match(_query, /timelineItems\(last: 1, itemTypes: \[BASE_REF_CHANGED_EVENT\]\)/);
      assert.equal(args.number, s.pr.number);
      return {repository: {pullRequest: {baseRefName: s.pr.base.ref, timelineItems: structuredClone(s.history)}}};
    }
    if (_query.includes('closingIssuesReferences')) {
      s.calls.push({name: 'closingReferences', args});
      await s.hooks.closingReferences?.(args);
      const index = args.cursor === null ? 0 : Number(args.cursor);
      return {repository: {pullRequest: {closingIssuesReferences: {
        nodes: s.referencePages[index].map(issue => typeof issue === 'number' ? {number: issue, repository: {nameWithOwner: repository}} : issue),
        pageInfo: {hasNextPage: index + 1 < s.referencePages.length, endCursor: String(index + 1)}
      }}}};
    }
    const c = s.comments.find(c => c.node_id === args.id);
    return {node: c ? {body: c.body, author: c.user, editor: s.editor ? {login: s.editor} : null, lastEditedAt: s.lastEditedAt, updatedAt: c.updated_at} : null};
  }, paginate: async (method, args) => {assert.equal(args.per_page, 100); return (await method(args)).data;}};
  s.go = () => execute(github, s.context, {info() {}, warning(message) { s.warnings.push(String(message)); }}, (resolve, delay) => {s.delays.push(delay); resolve();});
  s.workflow = (path = '.github/workflows/pr-verification.yml', sha = s.pr.head.sha) => {
    s.context.eventName = 'workflow_run';
    s.context.payload = {workflow_run: {
      head_sha: sha, head_branch: s.pr.head.ref, event: 'pull_request', path,
      pull_requests: [{number: s.pr.number}]
    }};
  };
  s.relay = sha => s.workflow(relayPath, sha);
  s.comment = () => {s.context.eventName = 'issue_comment'; s.context.payload = {action: 'edited', issue: {number: 7, pull_request: {}}};};
  s.relay();
  return s;
}

test('trusted exact-head low assessment and successful verify merge with a SHA precondition', async () => {
  const s = fixture(); await s.go(); assert.equal(s.merges.length, 1); assert.equal(s.merges[0].sha, A); assert.equal(s.merges[0].merge_method, 'merge');
});
for (const [name, change] of [
  ['draft', s => s.pr.draft = true], ['closed', s => s.pr.state = 'closed'], ['merged', s => s.pr.merged = true],
  ['fork', s => s.pr.head.repo.full_name = 'outsider/fork'], ['deleted fork', s => s.pr.head.repo = null],
  ['missing low label', s => s.pr.labels = []], ['contradictory high label', s => s.pr.labels.push({name: 'risk:high'})],
  ['pending label', s => s.pr.labels.push({name: 'risk:pending'})], ['unknown risk label', s => s.pr.labels.push({name: 'risk:unknown'})],
  ['untrusted author', s => s.roles.author = 'write'], ['untrusted labeler', s => s.roles.labeler = 'write'],
  ['missing label provenance', s => s.events = []], ['untrusted assessment author', s => s.roles.assessor = 'write'],
  ['absent assessment', s => s.comments = []], ['duplicate trusted assessment', s => s.comments.push({...s.comments[0], id: 12})],
  ['legacy comment', s => s.comments[0].body = '<!-- tactics-guru-pr-risk -->\nRisk low; head ' + A],
  ['stale head', s => s.comments[0].body = body(B)], ['non-low assessment', s => s.comments[0].body = body(A, 'medium')],
  ['embedded forged marker', s => s.comments[0].body = 'quoted\n' + body()], ['duplicate metadata', s => s.comments[0].body += body()],
  ['untrusted comment editor', s => {s.editor = 'outsider'; s.lastEditedAt = '2026-11-05';}],
  ['unknown comment editor', s => s.lastEditedAt = '2026-11-05'],
  ['wrong base CI', s => s.runs[0].pull_requests[0].base.ref = 'other'],
  ['wrong PR CI', s => s.runs[0].pull_requests = [{number: 8}]],
  ['missing CI', s => s.runs = []], ['old head CI', s => s.runs[0].head_sha = B],
  ['wrong CI event', s => s.runs[0].event = 'workflow_dispatch'], ['running CI', s => s.runs[0].status = 'in_progress'],
  ['failed CI workflow', s => s.runs[0].conclusion = 'failure'], ['missing verify job', s => s.jobs = []],
  ['skipped verify', s => s.jobs[0].conclusion = 'skipped'], ['failed verify', s => s.jobs[0].conclusion = 'failure'],
  ['pending verify', s => s.jobs[0].status = 'queued'], ['ambiguous verify', s => s.jobs.push({...s.jobs[0]})],
  ['changes requested', s => s.reviews = [{id: 1, user: {login: 'reviewer'}, state: 'CHANGES_REQUESTED'}]],
  ['latest failed rerun', s => s.runs.push({...s.runs[0], run_attempt: 2, conclusion: 'failure'})],
  ['latest new run pending', s => s.runs.push({...s.runs[0], id: 12, run_number: 2, status: 'queued', conclusion: null})]
]) test(`fails closed: ${name}`, async () => {const s = fixture(); change(s); await s.go(); assert.equal(s.merges.length, 0);});

test('untrusted forged comment cannot override trusted current assessment', async () => {
  const s = fixture(); s.comments.push({id: 22, user: {login: 'outsider'}, body: body(B)}); await s.go(); assert.equal(s.merges.length, 1);
});
test('latest label actor across pages is authoritative', async () => {
  const s = fixture(); s.events.push({id: 200, event: 'labeled', label: {name: 'risk:low'}, actor: {login: 'outsider'}}); await s.go(); assert.equal(s.merges.length, 0);
});
test('reviews are reduced globally, not page-by-page; later approval clears request', async () => {
  const s = fixture(); s.reviews = [{id: 2, user: {login: 'r'}, state: 'APPROVED'}, {id: 1, user: {login: 'r'}, state: 'CHANGES_REQUESTED'}, {id: 3, user: {login: 'r'}, state: 'COMMENTED'}]; await s.go(); assert.equal(s.merges.length, 1);
});
test('synchronize adds an eligibility barrier without deleting level provenance or unrelated labels', async () => {
  const s = fixture(); s.pr.head.sha = B; s.relay(); s.pr.labels.push({name: 'risk:high'}); await s.go(); assert.deepEqual(s.pr.labels.map(l => l.name).sort(), ['bug', 'risk:high', 'risk:low', 'risk:pending']); assert.equal(s.merges.length, 0);
});
test('rapid pushes ignore superseded relay runs and invalidate the current head', async () => {
  const s = fixture(); s.pr.head.sha = C; s.relay(B); await s.go();
  assert.deepEqual(s.calls.map(c => c.name), ['pr']);
  s.relay(); await s.go(); assert.equal(s.merges.length, 0); assert.ok(s.pr.labels.some(l => l.name === 'risk:pending'));
  s.comments[0].body = body(B); s.comment(); await s.go(); assert.equal(s.merges.length, 0);
});
test('a relay processed after assessment does not invalidate the current head', async () => {
  const s = fixture(); await s.go(); assert.equal(s.merges.length, 1); assert.equal(s.calls.filter(c => c.name === 'add').length, 0);
});
test('draft conversion invalidates even a current assessment', async () => {
  const s = fixture(); s.pr.draft = true; await s.go(); assert.equal(s.merges.length, 0); assert.ok(s.pr.labels.some(l => l.name === 'risk:pending'));
});
test('CI-before-assessment: comment event merges once evidence and labels are complete', async () => {
  const s = fixture(); s.comments = []; s.workflow(); await s.go(); assert.equal(s.merges.length, 0);
  s.comments = [fixture().comments[0]]; s.comment(); await s.go(); assert.equal(s.merges.length, 1);
});
test('assessment-before-CI: completed workflow event rechecks current evidence', async () => {
  const s = fixture(); s.runs[0].status = 'in_progress'; s.comment(); await s.go(); assert.equal(s.merges.length, 0);
  s.runs[0].status = 'completed'; s.workflow(); await s.go(); assert.equal(s.merges.length, 1);
});
test('pending removal re-evaluates even when low label already existed', async () => {
  const s = fixture(); s.pr.labels.push({name: 'risk:pending'}); s.comment(); await s.go(); assert.equal(s.merges.length, 0);
  s.pr.labels = s.pr.labels.filter(l => l.name !== 'risk:pending'); s.relay(); await s.go(); assert.equal(s.merges.length, 1);
});
test('a manually dispatched upstream run is ignored', async () => {
  const s = fixture(); s.context.payload.workflow_run.event = 'workflow_dispatch';
  await s.go(); assert.deepEqual(s.calls, []);
});
test('an upstream run from another workflow file is ignored', async () => {
  const s = fixture(); s.workflow('.github/workflows/other.yml');
  await s.go(); assert.deepEqual(s.calls, []);
});
test('a relay does not re-evaluate a PR on a different branch sharing its commit', async () => {
  const s = fixture(); s.pr.head.ref = 'other';
  await s.go(); assert.deepEqual(s.calls.map(call => call.name), ['pr']);
});
test('a relay uses PR numbers from the run even when the head is already on main', async () => {
  const s = fixture();
  s.hooks.listPRs = () => { throw new Error('Unexpected fallback lookup'); };
  await s.go();
  assert.equal(s.merges[0].pull_number, 7);
});
test('a relay without PR metadata falls back to open PRs on the source branch', async () => {
  const s = fixture(); s.context.payload.workflow_run.pull_requests = [];
  await s.go();
  assert.deepEqual(s.calls.slice(0, 2).map(call => call.name), ['listPRs', 'pr']);
  assert.equal(s.merges[0].pull_number, 7);
});
test('a rejected merge does not stop the relay from evaluating another PR on the same branch', async () => {
  const s = fixture();
  s.context.payload.workflow_run.pull_requests = [{number: 7}, {number: 8}];
  s.runs.push({...s.runs[0], id: 12, pull_requests: [{number: 8, base: {ref: 'main'}}]});
  s.hooks.pr = ({pull_number}) => {
    s.pr.number = pull_number;
  };
  s.hooks.merge = ({pull_number}) => {
    if (pull_number === 7) throw Object.assign(new Error('Branch protection blocks merge'), {status: 405});
  };

  await assert.rejects(s.go(), /Branch protection blocks merge/);
  assert.deepEqual(s.merges.map(merge => merge.pull_number), [8]);
});
for (const [name, hook, change] of [
  ['base change', 'pr', s => s.pr.base.ref = 'other'],
  ['head push', 'pr', s => s.pr.head.sha = B], ['draft conversion', 'pr', s => s.pr.draft = true],
  ['new conflicting label', 'pr', s => s.pr.labels.push({name: 'risk:high'})],
  ['stale result overwrite', 'comments', s => s.comments[0].body = body(B)],
  ['changed assessment', 'comments', s => s.comments[0].body = body(A, 'high')],
  ['new labeler', 'events', s => s.events.push({id: 999, event: 'labeled', label: {name: 'risk:low'}, actor: {login: 'outsider'}})],
  ['CI rerun', 'runs', s => s.runs[0].status = 'in_progress'],
  ['new requested changes', 'reviews', s => s.reviews.push({id: 999, user: {login: 'r'}, state: 'CHANGES_REQUESTED'})]
]) test(`final recheck blocks ${name}`, async () => {const s = fixture(); s.hooks[hook] = (_, n) => {if (n === 2) change(s);}; await s.go(); assert.equal(s.merges.length, 0);});
test('push after final read is rejected atomically by merge SHA', async () => {
  const s = fixture(); s.hooks.merge = () => s.pr.head.sha = B; await assert.rejects(s.go(), /Head changed/); assert.equal(s.merges.length, 0);
});
test('unexpected API error fails closed', async () => {
  const s = fixture(); s.hooks.permission = () => {throw Object.assign(new Error('rate limit'), {status: 403});}; await assert.rejects(s.go(), /rate limit/); assert.equal(s.merges.length, 0);
});
test('workflow never executes untrusted code and all event families share a lock', () => {
  assert.doesNotMatch(yaml, /pull_request_target|actions\/checkout|downloadArtifact|eval\(|child_process|spawn\(/);
  assert.match(yaml, /workflow_run:\n    workflows: \["PR verification", "Auto-merge PR events"\]\n    types: \[completed\]/);
  assert.match(yaml, /github.event.workflow_run.head_repository.full_name == github.repository/);
  assert.match(relayYaml, /pull_request:\n    types: \[opened, reopened, synchronize, ready_for_review, converted_to_draft, labeled, unlabeled\]/);
  assert.match(relayYaml, /^permissions: \{\}$/m);
  assert.match(relayYaml, /github.event.pull_request.head.repo.full_name == github.repository/);
  assert.doesNotMatch(relayYaml, /uses:|secrets\.|run: (?!'true'$)/m);
  assert.match(yaml, /issue_comment:\n    types: \[created, edited, deleted\]/);
  assert.match(yaml, /group: auto-merge-low-risk-\$\{\{ github.repository \}\}/);
  assert.match(yaml, /cancel-in-progress: false/);
});

test('queue retains pending events across PRs', () => {assert.match(yaml, /queue: max/);});

test('draft-only PR is ignored without labels or comments', async () => {const s = fixture(); s.pr.draft = true; s.pr.labels = [{name: 'bug'}]; s.comments = []; await s.go(); assert.equal(s.calls.some(c => ['add', 'remove', 'merge'].includes(c.name)), false);});

test('creates pending label when absent', async () => {const s = fixture(); s.pr.head.sha = B; s.relay(); s.hooks.getLabel = (_, n) => {if (n === 1) throw Object.assign(new Error('missing'), {status: 404});}; await s.go(); assert.equal(s.calls.filter(c => c.name === 'createLabel').length, 1); assert.equal(s.merges.length, 0);});

// Simulates the external assessor's ordered publication, including its final read.
function racingAssessment(level = 'low') {
  const s = fixture();
  s.pr.head.sha = B; s.relay(); s.runs[0].head_sha = B;
  s.publish = () => {
    s.comments[0].body = body(B, level);
    s.comments[0].updated_at = '2026-11-05T13:00:00Z';
    s.pr.labels = [{name: `risk:${level}`}, {name: 'bug'}];
    s.events.push({id: 20, event: 'labeled', label: {name: `risk:${level}`}, actor: {login: 'assessor'}});
    assert.equal(s.pr.head.sha, B);
    assert.deepEqual(s.pr.labels.map(l => l.name), [`risk:${level}`, 'bug']);
  };
  return s;
}
for (const [timing, hook, count] of [
  ['during freshRecord read', 'comments', 2],
  ['between freshRecord and addLabels', 'add', 1],
  ['after addLabels', 'comments', 3]
]) test(`recovers assessor completion ${timing} without another event`, async () => {
  const s = racingAssessment();
  s.hooks[hook] = (_, n) => {if (n === count) s.publish();};
  await s.go();
  assert.deepEqual(s.pr.labels.map(l => l.name).sort(), ['bug', 'risk:low']);
  assert.equal(s.events.at(-1).actor.login, 'assessor');
  assert.equal(s.calls.some(c => c.name === 'remove' && c.args.name !== 'risk:pending'), false);
  assert.equal(s.calls.some(c => c.name === 'add' && c.args.labels.some(l => l !== 'risk:pending')), false);
  assert.equal(s.merges.length, 1); assert.equal(s.merges[0].sha, B);
});
for (const level of ['medium', 'high', 'critical']) test(`recovers completed ${level} assessment without merging`, async () => {
  const s = racingAssessment(level); s.hooks.add = () => s.publish();
  await s.go(); assert.deepEqual(s.pr.labels.map(l => l.name).sort(), ['bug', `risk:${level}`]); assert.equal(s.merges.length, 0);
});
for (const [name, change] of [
  ['new head', s => s.pr.head.sha = C],
  ['draft', s => s.pr.draft = true],
  ['closed', s => s.pr.state = 'closed'],
  ['fork', s => s.pr.head.repo.full_name = 'outsider/fork'],
  ['base', s => s.pr.base.ref = 'other'],
  ['stale assessment', s => s.comments[0].body = body(A)],
  ['changed level', s => s.comments[0].body = body(B, 'high')],
  ['untrusted editor', s => {s.editor = 'outsider'; s.lastEditedAt = 'now';}],
  ['untrusted creator', s => s.roles.assessor = 'write'],
  ['missing label', s => s.pr.labels = [{name: 'risk:pending'}]],
  ['conflicting level', s => s.pr.labels.push({name: 'risk:high'})],
  ['unknown label', s => s.pr.labels.push({name: 'risk:unknown'})],
  ['untrusted actor', s => s.events.push({id: 30, event: 'labeled', label: {name: 'risk:low'}, actor: {login: 'outsider'}})],
  ['missing provenance', s => s.events = []]
]) test(`recovery fails closed on ${name}`, async () => {
  const s = racingAssessment(); s.hooks.add = () => s.publish();
  s.hooks.comments = (_, n) => {if (n === 3) change(s);};
  await s.go(); assert.equal(s.merges.length, 0); assert.ok(s.pr.labels.some(l => l.name === 'risk:pending'));
});
for (const [name, hook, count, change] of [
  ['head', 'pr', 4, s => s.pr.head.sha = C],
  ['assessment', 'comments', 4, s => s.comments[0].body = body(B, 'high')],
  ['label actor', 'events', 2, s => s.events.push({id: 30, event: 'labeled', label: {name: 'risk:low'}, actor: {login: 'outsider'}})],
  ['label conflict', 'pr', 4, s => s.pr.labels.push({name: 'risk:high'})]
]) test(`recovery recheck rejects changed ${name}`, async () => {
  const s = racingAssessment(); s.hooks.add = () => s.publish();
  s.hooks[hook] = (_, n) => {if (n === count) change(s);};
  await s.go(); assert.equal(s.merges.length, 0); assert.ok(s.pr.labels.some(l => l.name === 'risk:pending'));
});
test('push during pending removal cannot merge the old or unassessed head', async () => {
  const s = racingAssessment(); s.hooks.add = () => s.publish(); s.hooks.remove = () => s.pr.head.sha = C;
  await s.go(); assert.equal(s.merges.length, 0);
});
test('late assessor finishes after recovery read and clears pending itself', async () => {
  const s = racingAssessment(); s.hooks.pr = (_, n) => {if (n === 3) s.publish();};
  await s.go(); assert.equal(s.merges.length, 0); assert.equal(s.pr.labels.some(l => l.name === 'risk:pending'), false);
  s.hooks = {}; s.comment(); await s.go(); assert.equal(s.merges.length, 1);
});
test('pending recovery does not bypass failed verification', async () => {
  const s = racingAssessment(); s.hooks.add = () => s.publish(); s.runs[0].conclusion = 'failure';
  await s.go(); assert.equal(s.pr.labels.some(l => l.name === 'risk:pending'), false); assert.equal(s.merges.length, 0);
});
test('pending recovery API failure fails closed', async () => {
  const s = racingAssessment(); s.hooks.add = () => s.publish();
  s.hooks.remove = () => {throw new Error('rate limit');};
  await assert.rejects(s.go(), /rate limit/); assert.equal(s.merges.length, 0); assert.ok(s.pr.labels.some(l => l.name === 'risk:pending'));
});


test('completion during refresh re-reads labels cleared after the PR snapshot', async () => {
  const s = racingAssessment(); s.pr.labels.push({name: 'risk:pending'});
  s.hooks.comments = (_, n) => {if (n === 2) s.publish();};
  await s.go(); assert.equal(s.pr.labels.some(l => l.name === 'risk:pending'), false); assert.equal(s.merges.length, 1);
});

test('merged PR closes authoritative references with state_reason completed', async () => {
  const s = fixture(); s.referencePages = [[42]]; await s.go();
  assert.equal(s.merges.length, 1);
  assert.deepEqual(s.closes.map(c => [c.issue_number, c.state, c.state_reason]), [[42, 'closed', 'completed']]);
  assert.ok(s.calls.findIndex(c => c.name === 'issueUpdate') > s.calls.findIndex(c => c.name === 'merge'));
});
test('pagination deduplicates references and excludes other repositories', async () => {
  const s = fixture(); s.referencePages = [[10, {number: 99, repository: {nameWithOwner: 'other/repo'}}], [11, 10]];
  await s.go(); assert.deepEqual(s.closes.map(c => c.issue_number), [10, 11]);
});
for (const base of ['feature-parent', 'Main', 'trunk']) test(`verified low-risk PR targeting ${base} stays open`, async () => {
  const s = fixture();
  s.pr.base.ref = s.runs[0].pull_requests[0].base.ref = base;
  if (base === 'trunk') s.pr.base.repo.default_branch = base;
  s.referencePages = [[42]];
  await s.go();
  s.comment(); await s.go();
  s.workflow(); await s.go();
  assert.equal(s.merges.length, 0);
  assert.equal(s.closes.length, 0);
  assert.equal(s.calls.some(c => c.name === 'closingReferences'), false);
});
test('stacked PRs still invalidate stale assessments and reconcile pending labels', async () => {
  const s = racingAssessment();
  s.pr.base.ref = s.runs[0].pull_requests[0].base.ref = 'parent';
  s.hooks.add = () => s.publish();
  await s.go();
  assert.ok(s.calls.some(c => c.name === 'remove' && c.args.name === 'risk:pending'));
  assert.equal(s.merges.length, 0);
});
test('retargeting to main requires successful main verification for the same head', async () => {
  const verification = normalizeWorkflow(readFileSync(new URL('../../.github/workflows/pr-verification.yml', import.meta.url), 'utf8'));
  assert.match(verification, /pull_request:\n(?:    #.*\n)*    types: \[opened, synchronize, reopened, edited\]/);
  const s = fixture();
  s.pr.base.ref = s.runs[0].pull_requests[0].base.ref = 'parent';
  await s.go();
  s.pr.base.ref = 'main';
  s.comment(); await s.go();
  const run = {...fixture().runs[0], id: 12, run_number: 2, status: 'queued', conclusion: null};
  s.runs.push(run);
  await s.go();
  assert.equal(s.merges.length, 0);
  run.status = 'completed'; run.conclusion = 'success';
  s.workflow(); await s.go();
  assert.deepEqual(s.merges.map(m => m.sha), [A]);
});
function returnToMain(s) {
  s.pr.base.ref = 'main';
  s.history = {pageCount: 1, nodes: [{id: 'back', currentRefName: 'main', createdAt: '2026-11-05T12:05:00Z'}]};
}
test('returning to main on the same head requires a new run after the latest base change', async () => {
  const s = fixture();
  s.pr.base.ref = 'parent';
  s.history = {pageCount: 1, nodes: [{id: 'away', currentRefName: 'parent', createdAt: '2026-11-05T12:03:00Z'}]};
  await s.go();
  returnToMain(s);
  s.comment(); await s.go();
  assert.equal(s.merges.length, 0);
  s.runs[0].run_attempt++;
  s.workflow(); await s.go();
  assert.equal(s.merges.length, 0);
  s.runs.push({...s.runs[0], id: 12, run_number: 2, run_attempt: 1, created_at: '2026-11-05T12:05:01Z'});
  await s.go();
  assert.deepEqual(s.merges.map(m => m.sha), [A]);
});
for (const [name, change] of [
  ['missing history', s => s.history = null],
  ['missing event', s => s.history.nodes = []],
  ['previous target', s => s.history.nodes[0].currentRefName = 'parent'],
  ['missing change time', s => delete s.history.nodes[0].createdAt],
  ['missing run time', s => delete s.runs[0].created_at],
  ['same second', s => s.runs[0].created_at = s.history.nodes[0].createdAt]
]) test(`retarget freshness fails closed: ${name}`, async () => {
  const s = fixture(); returnToMain(s);
  s.runs[0].created_at = '2026-11-05T12:06:00Z';
  change(s);
  await s.go();
  assert.equal(s.merges.length, 0);
});
test('final verification rechecks base history even when the live ref is main again', async () => {
  const s = fixture();
  s.hooks.closingReferences = () => returnToMain(s);
  await s.go();
  assert.equal(s.merges.length, 0);
});
test('retargeting away from main during reference lookup prevents merge', async () => {
  const s = fixture();
  s.hooks.closingReferences = () => {s.pr.base.ref = 'parent';};
  await s.go();
  assert.equal(s.merges.length, 0);
});
test('main skips issue closure if it is no longer the default branch', async () => {
  const s = fixture(); s.pr.base.repo.default_branch = 'trunk';
  s.referencePages = [[42]]; await s.go();
  assert.equal(s.merges.length, 1); assert.equal(s.closes.length, 0);
});
test('body text alone never closes issues without authoritative references', async () => {
  const s = fixture(); s.pr.body = 'Closes #42'; await s.go();
  assert.equal(s.merges.length, 1); assert.equal(s.calls.some(c => c.name === 'issueGet'), false);
});
test('already closed issues and PR numbers are skipped', async () => {
  const s = fixture(); s.referencePages = [[42, 43]]; s.issues[42] = {state: 'closed'};
  s.issues[43] = {state: 'open', pull_request: {}}; await s.go();
  assert.equal(s.merges.length, 1); assert.equal(s.closes.length, 0);
});
test('transient close failures retry, permanent failures warn and continue', async () => {
  const s = fixture(); s.referencePages = [[42, 43, 44]]; let attempts = 0;
  s.hooks.issueUpdate = a => {
    if (a.issue_number === 42 && ++attempts < 3) throw Object.assign(new Error('Temporary'), {status: 503});
    if (a.issue_number === 43) throw Object.assign(new Error('Forbidden'), {status: 403});
  };
  await s.go(); assert.equal(s.merges.length, 1); assert.equal(attempts, 3); assert.deepEqual(s.delays, [1000, 2000]);
  assert.deepEqual(s.closes.map(c => c.issue_number), [42, 44]); assert.equal(s.warnings.length, 1);
  assert.match(s.warnings[0], /issues\/43/);
});
test('reference lookup failure warns after merge and never guesses from body', async () => {
  const s = fixture(); s.pr.body = 'Closes #42';
  s.hooks.closingReferences = () => {throw Object.assign(new Error('Unavailable'), {status: 503});};
  await s.go(); assert.equal(s.merges.length, 1); assert.equal(s.closes.length, 0);
  assert.equal(s.calls.filter(c => c.name === 'closingReferences').length, 3); assert.equal(s.warnings.length, 1);
});
test('failed merge never closes referenced issues', async () => {
  const s = fixture(); s.referencePages = [[42]];
  s.hooks.merge = () => {throw new Error('Merge failed');};
  await assert.rejects(s.go(), /Merge failed/); assert.equal(s.closes.length, 0);
});
test('body change during reference lookup prevents stale-reference merge', async () => {
  const s = fixture(); s.referencePages = [[42]];
  s.hooks.closingReferences = () => {s.pr.body = 'Changed';};
  await s.go(); assert.equal(s.merges.length, 0); assert.equal(s.closes.length, 0);
});

test('retry exhaustion warns and continues with remaining issues', async () => {
  const s = fixture(); s.referencePages = [[42, 43]];
  s.hooks.issueUpdate = a => {
    if (a.issue_number === 42) throw Object.assign(new Error('Unavailable'), {status: 503});
  };
  await s.go();
  assert.equal(s.merges.length, 1);
  assert.deepEqual(s.delays, [1000, 2000]);
  assert.equal(s.calls.filter(c => c.name === 'issueUpdate' && c.args.issue_number === 42).length, 3);
  assert.deepEqual(s.closes.map(c => c.issue_number), [43]);
  assert.equal(s.warnings.length, 1);
});
test('rate-limit retry honors server delay including secondary limit response', async () => {
  const s = fixture(); s.referencePages = [[42]];
  s.hooks.issueUpdate = (_, n) => {
    if (n < 3) throw Object.assign(new Error('Rate limited'), {
      status: n === 1 ? 429 : 403, response: {headers: {'retry-after': '3'}}
    });
  };
  await s.go(); assert.deepEqual(s.delays, [3000, 3000]);
  assert.equal(s.closes.length, 1); assert.equal(s.warnings.length, 0);
});
test('retry-after beyond delay budget warns without retrying early', async () => {
  const s = fixture(); s.referencePages = [[42, 43]];
  s.hooks.issueUpdate = a => {
    if (a.issue_number === 42) throw Object.assign(new Error('Rate limited'), {
      status: 429, response: {headers: {'retry-after': '60'}}
    });
  };
  await s.go(); assert.deepEqual(s.delays, []);
  assert.deepEqual(s.closes.map(c => c.issue_number), [43]); assert.equal(s.warnings.length, 1);
});
