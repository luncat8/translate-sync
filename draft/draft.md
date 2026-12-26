html js. no build, it is ok to use server to save files and other things that is difficult in browser. just do not use bundlers, or other multi-stage and heavy approaches .

text editor with split screen.
user select 2 files for left and right side.
scroll sync lines.


selected line: line where cursor is. if selected line goes above view - selected is top line. highlight number of selected line.

selected sentence: split selected line by '.', skip empty, where cursor is selected.

ctr1 copy current left and current right 'selected line'.
ctr2 copy current left and current right 'selected sentence'.
ctr3 paste text to replace in same place as previous copy position.

Copy sentence - should proper split text by '.' and select according cursor position and corresponding text from other side


think about it as translation helper app - it should recreate structure so user can easy paste translation. he copy - pass it to LLM, then paste and fixed source and translation sit on proper place and become in sync.



store last opened, settings and positions.

think what technology better to use


sync selected line L and R textarea.
if one panel has longer line because wrap long text this also should count if possible to create corresponding gaps and align same lines. should work fast, no need to render whole text.


checked by default
[x] checkbox to make scroll discrete by lines
[x] checkbox wrap long lines 

after select line small ico buttons appears in the center, between L R in same Y row, to copy line left or right. click replace line; shift-click insert line and shift below content.
copy to right/left should pad missing lines if text is shorter. press enter should not cause long row, i mean new line empty cell is 1 row, not 2.

typical editing of both L R text possible - type, new lines, copy-paste should work




make in gui test to easy fill long text to visible scroll, copy and inspect result



### validation

- ensure after select left or right line then corresponding line Y is same.
- ensure round-trip copy selected sentence - paste give same result
...

### example

sync selection and copy. 
user set cursor | in 
left line5. '1.2|22' ('|' is cursor)
	app highlight '5' on both panels

right line5 contain 'b.c.d'

user press ctr2
	app copy '222' (selected sentences[1]) and 'c.' (corresponding right)
clipboard:
## left data:
222
## right data:
c.

user change clipboard to
'
clipboard:
## left data:
## right data:
c2
' and press ctr3

app replace text and it will contain
left line5. '1.'
right line5  'b.c2d'



## checkbox enable historical highlight (deferred, plan for next version)

if git available - lazy load and show historical versions of both files in dropdown above them and allow to select historical version. Highlight difference current from historical. 
above file also button to save and button to commit to git only this file. if git not init yet - init it.




