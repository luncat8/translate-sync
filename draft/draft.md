html js. no build.

text editor with split screen.
user select 2 files for left and right side.
scroll sync lines.



selected line: line where cursor is. if selected line goes above view - selected is top line. highlight number of selected line.
selected sentence: split selected line by '.', skip empty, where cursor is selected.

ctr1 copy current left and current right 'selected line'.
ctr2 copy current left and current right 'selected sentence'.
ctr3 paste text to replace in same place as previous copy position.

store last opened, settings and positions.

think what technology better to use


sync selected line L and R textarea. if one has longer line because wrap long text this also should count. should work fast, no need to render whole text.

- checkbox to make scroll discrete by lines.
- checkbox wrap long lines, checked by default

 after select line small ico buttons appears in the center to copy line left or right. click replace line; shift-click insert line and shift below content.

make in gui test to easy fill long text to visible scroll, copy and inspect result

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
c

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



## checkbox enable historical highlight

if git available - lazy load and show historical versions of both files in dropdown above them and allow to select historical version. Highlight difference current from historical. 
above file also button to save and button to commit to git only this file. if git not init yet - init it.




