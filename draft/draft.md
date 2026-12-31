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

## launcher py script

double click - start server and open browser.





##


do not use __pycache__


allow paste full path in input field like
"C:\Text\translate-sync\draft\example1\target-en.txt" with or without "", any format from linux and windows.
search and trim relative to server root properly.
e.g. to
draft/example1/target-en.txt

to easy paste path.



button - commit this file -  comment message input field empty by default, use date + field str. so by default only date unless user type something. use same button 'Commit this file
' -> commit now. so user can click again same place to fast commit.

need to auto-close msg field after commit


it is more convenient to save position and load be same line from top of current view.


before run agent - commit to git. during work it save without commit. history show line's difference current from last commit by default



## approved translation linked -> skip
## both are empty line  -> skip, nothing to translate.

## text mismatch
LLM analyze -> report mismatch -> stop.
if right text is very different from left source or left empty and right is not - better to stop, scroll to position, so user can decide what do next. so let LLM answer that text it mismatch and stop.

## we have left source and right target:
LLM analyze -> 
right target:
empty -> translate
outdated (link broken because of change) -> update
not approved (not linked) -> review, minimal improve or skip




agent told:
>>mismatch → the model says it, the run stops: a new mismatch: <reason> answer writes nothing, counts as halted, scrolls to the row, ends the run with the model's reason in the log. No local similarity score, so the walker never invents a reason to touch text.

pass previous and few next (not empty) lines so LLM can understand cases when it was insertion in text and correctly continue working without told mismatch on every such edits.



1. keep only actual links after save. remove that not exist in any L and R documents
2. links to be companion of translation file with different file extension.



instead of browser storage
save as source file companion - this will be project save file. button to open it to restore source, target, position, links, etc.

project file should not contain links, but only reference .links file
also do not save settings that is same as default. because if we save default prompt and app update user dont know the prompt updated, etc. so better save only settings that user changes and different from default.




implement search: last interacted left/right panel is active. search crt-f scroll into view found result, has button next.


feel free to improve interfaces to make this easy possible and/or system prompt.
i think system prompt and behavior should be improved. typically i use  'keeping style, rhythm and emphasis'. and if source not changed agent should not repeat it. so firstly agent make decision should change source or not, if not - he skip 1st part of format and write only translation.

