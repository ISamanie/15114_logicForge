build the game in spec.md, ask any clarifying questions you need before starting

how do i open this in my browser

wires should only be allowed to go straight if users want curved wires they must click to set the corner, and then they can extend the wire perpendicularly. The user should also be able to highlight a group of blocks to move them.

and, or, not, xor, and xnor should have the appropriate circuit diagram on the block
users should also be able to copy and paste groups of circuit blocks

make it so that users can more easily snap wires to outputs
there is still something wonky about the wires when a wire lines up with a terminal and the user clicks the terminal the wire should automatically place the corner and route to the output pit
*pin

I dont like the order of the hints given by bit, it should start from the smallest thing that could be wrong such as missing/hanging wires or two inputs being connected, and should progress in utility from there. The final hint should essentially just tell the user how to wire up the ciruit.

i dislike the ui of the game generate some images of alternatives that fit the theme of the game
I like the oscilloscope version, implement that but keep all the functionality that the current version has, implement this in the v2 folder

i like it but the playable screen is too small, move the text above the screen to the right
move v2 to the other folder in the project 15114_proj2_v2

use this type of font for the game — with the attached pixel-font reference.

The truth table should not record past input combinations, it should only show the output of the current inputs, the current design records past combinations and does not update properly when the circuit is updated.

the search bar for components got removed in the ui change iteration, add it back on the block that has the component heading

add small text next to the output pin with the propogation delay of that pin, this means for custom ics with different outputs each must have their own propogation delay.

The wording of this hint for the parrallel prefix adder is unclear, "Combine adjacent groups using Ghigh OR (Phigh AND Glow) and Phigh AND Plow." change it to clearly communicate what is being computed with these two logical functions and how they connect to the system.

Allow for wires to be left floating if users type enter
 
Allow for wires to be named, for better organization/readability

get rid of the name wire box instead allow wires to be renamed by double clicking

Allow wires to branch(ie if the user clicks a wire at a mid point, split it and allow the signal to propogate to both endpoints.)

Allow for input/outpit switches/leds to be renamed via double click

allow custom ics to be used in campaign missions

waveform viewer should analyze the circuit with a normal clock (ie the clock should automatically flip every cycle) , inputs on clock edges should be programmable

i want to add more functionality to the waveform viewer, i want to allow the user to provide the program with a csv file where the first column represents the time, and the second column provides the value of the first input, the second column the value of the 2nd input and so on.( the program should assume the input remains constant if no column is given). Would a text file be the best option for this, what would you recommend(we ended up using csv)

the downloadable template should read the current circuit and prefill with the appropriate input signal names

the waveform should also provide a downloadable output file of the same format 

the signal at t = 20 should be metastable, not remain at 0, make it such that this is reflected accurately in the waveform viewer by using a filled box, and writing an x to the waveform output.

add this case to the test suite along with the opposite case ie signal moves from 0->1 instead.
 
the tick marks on the waveform viewer do not match up with the signals (example here look at the 10 tick mark)

make it so that the user can choose whatever level they want, they do not need to finish a level before moving on to the next

make sure to run test on the blueprint implementation againsts the reference solutions to make sure the blueprint design passes the accompanying campaign mission.