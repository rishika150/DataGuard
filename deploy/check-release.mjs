// Check local evidence against current Git HEAD. Never run git archive on a dirty tree.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trim();
const sha = git('rev-parse','HEAD');
assert(!git('status','--porcelain'),'Commit reviewed changes, then rerun final checks');
const files = git('ls-files').split('\n');
for(const name of files) {
  if (/(^|\/)(\.env($|\.)|\.claude\/|CLAUDE\.md$|release-reference\/|design-reference\/|MASTER_SPEC\.md$|STATUS\.md$|.*\.(key|pem)$)/i.test(name) && !/(^|\/)\.env\.example$/.test(name)) throw Error('Review private path: '+name);
}
const read = p=>JSON.parse(readFileSync(p,'utf8'));
const v = read('reports/verify.json'), t=read('reports/https.json');
assert(v.passed && v.workingTreeClean && v.commit===sha, 'Missing current clean verification');
assert(t.clean && t.commit===sha && t.checks.length>=7,'Missing current HTTPS rehearsal');
for(const name of ['build','typecheck','lint','openapi','unit','integration','stack','audit-production']) {
  assert(v.results.some(x=>x.name===name && x.exitCode===0),'Missing gate '+name);
}
const b=read('docs/benchmarks/results.json');
assert(b.environment.workingTreeClean && /^[a-f0-9]{40}$/.test(b.environment.commit));
git('merge-base','--is-ancestor',b.environment.commit,sha);
assert(!git('diff','--name-only',b.environment.commit,sha,'--','.',':(exclude)docs/**',':(exclude)README.md'), 'Executable files changed after benchmark. Benchmark again.');
for (const n of [10000,50000,100000]){
  const s=b.sizes.find(x=>x.recordsPerSource===n);
  assert(s && s.errors===0 && s.recordsProcessedPerRun===2*n && s.warmupRuns>=2);
  assert(Array.isArray(s.samples) && s.samples.length===s.measuredRuns && s.samples.length>=20);
  const metrics = {
    executionMs:s.executionMs, postgresReadMs:s.databaseReadMs.postgres, mongodbReadMs:s.databaseReadMs.mongodb,
    postgresLatencyMs:s.connectivityLatencyMs.postgres, mongodbLatencyMs:s.connectivityLatencyMs.mongodb,
    validationMs:s.validationMs
  };
  for(const [name,summary] of Object.entries(metrics)){
    const values=s.samples.map(sample=>sample[name]).sort((a,b)=>a-b);
    assert(values.every(v=>Number.isFinite(v) && v>=0 && (name!=='executionMs'||v>0)),name);
    const len=values.length;
    const expected={median:(values[Math.floor((len-1)/2)]+values[Math.floor(len/2)])/2,
      p95:values[Math.ceil(.95*len)-1],min:values[0],max:values[len-1]};
    for(const [key,value] of Object.entries(expected)) assert.equal(summary[key],Math.round(value*10)/10,n+' '+name+' '+key);
  }
  console.log(n,'records/source',s.samples.length,'samples, median',s.executionMs.median,'ms, P95',s.executionMs.p95,'ms');
}
assert(b.boundary.atCap.fullyCompared && b.boundary.overCap.recordsPerSource===100001 && b.boundary.overCap.runs>=3 && b.boundary.overCap.refusedAsInconclusive);
console.log('Local evidence checks passed at',sha,'| No external deployment or live provider claim.');
