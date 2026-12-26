
## checkbox enable historical highlight

if git available - lazy load and show historical versions of both files in dropdown above them and allow to select historical version. Highlight difference current from historical. 
above file also button to save and button to commit to git only this file. if git not init yet - init it.

typical use case:
user have new text and want easy to see highlight what changed and navigate to next change to update translation.
then after translation paste user want to see highlighted what changes was made in translation

you may use git, some good dif lib, diff-match-patch or write own. think what is better for this.

in git history mode :
do not need separate textarea for diff comparison, instead:
press line number in this mode (only while pressed)

press => show difference current from selected version.
shift press => show selected version (old from git). By default selected version is last committed. so after paste or type it show difference uncommitted with last in git.

show it in place, single line



example (may has bugs)

function esc(s) {
  return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

// LCS diff over arrays -> [{type: 'eq'|'del'|'ins', value}]
function diffArrays(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({length: n + 1}, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i+1][j+1] + 1 : Math.max(dp[i+1][j], dp[i][j+1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({type:'eq', value:a[i]}); i++; j++; }
    else if (dp[i+1][j] >= dp[i][j+1]) ops.push({type:'del', value:a[i++]});
    else ops.push({type:'ins', value:b[j++]});
  }
  while (i < n) ops.push({type:'del', value:a[i++]});
  while (j < m) ops.push({type:'ins', value:b[j++]});
  return ops;
}

// Word-level diff of two lines; keeps whitespace tokens so spacing is preserved
function wordDiff(a, b) {
  return diffArrays(a.split(/(\s+)/), b.split(/(\s+)/)).map(o =>
    o.type === 'eq' ? esc(o.value)
    : o.type === 'del' ? `<del>${esc(o.value)}</del>`
    : `<ins>${esc(o.value)}</ins>`
  ).join('');
}

function diffText(oldText, newText) {
  const ops = diffArrays(oldText.split('\n'), newText.split('\n'));
  const out = [];
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k];
    if (op.type === 'eq') {
      out.push(`<div class="eq">  ${esc(op.value)}</div>`);
    } else if (op.type === 'del' && ops[k+1]?.type === 'ins') {
      // Replaced line: show word-level changes on one line
      out.push(`<div class="chg">~ ${wordDiff(op.value, ops[k+1].value)}</div>`);
      k++;
    } else if (op.type === 'del') {
      out.push(`<div class="del">- ${esc(op.value)}</div>`);
    } else {
      out.push(`<div class="ins">+ ${esc(op.value)}</div>`);
    }
  }
  return out.join('');
}

function run() {
  document.getElementById('out').innerHTML =
    diffText(document.getElementById('a').value, document.getElementById('b').value);
}






->
0.2-git-history-plan.md
