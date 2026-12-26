checkbox use LLM . instead of copy-paste lines / sentence - call LLM api.

## discover local server api default ports. 

fast search of available default running servers like

Unsloth desktop   http://127.0.0.1:8888/v1
llamacpp
atomic chat
kobold
lmstudio

show dropdown and select 1st that available and have loaded model.

if nothing loaded - then previous loaded or list available

## wire GUI

settings field prompt, editable, above main text. think good short prompt that ask to translate or update translation from left to right and return in proper formatting. feel free to improve separators or format to better work with typical LLM like Qwen4-35b


i suggest adjustable prompt
[] ask to minimal fix source (typo, punctuation mark)
[x] translate, keep style and rhythm. (checked by default)

button send to LLM -> combine prompt + left + right

receive answer, parse, paste to document.
highlight changes.

log drawer with whole send and receive data


use checkbox and change buttons behavior from copy to send 

[ ] Send to LLM

Copy line
Copy sentence
Paste to place


--

[x] Send to LLM

line
sentence