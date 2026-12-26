
## checkbox enable historical highlight

if git available - lazy load and show historical versions of both files in dropdown above them and allow to select historical version. Highlight difference current from historical. 
above file also button to save and button to commit to git only this file. if git not init yet - init it.

typical use case:
user have new text and want easy to see highlight what changed and navigate to next change to update translation.
then after translation paste user want to see highlighted what changes was made in translation

you may use git, some good dif lib, acorn or write own. think what is better for this.

do not need separate textarea for diff comparison, instead:
press line number in this mode also preview previous version in place while pressed.

->
0.2-git-history-plan.md
