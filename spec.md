


Create a serverless digital logic simulator and sandbox game that runs using html, java, and webgl. The game will have two modes, campaign and sandbox. Campaign will walk players through basic digital circuits starting from the most fundamental basic gates NAND and NOR to build AND, OR, NOT, muxs, decoders, adders etc. And Sandbox will allow users to create and save their own circuits. Designs can be saved as modules that can be used in new modules. More complex circuits include ripple-carry, kogge stone, and brent kung adders, multipliers, and a small cpu.

User created modules should be stored locally in the broswer such that they may be used across sessions.

Wire Wires should only be allowed to move vertically or horizontally.
Components Foundational circuits(AND, NOT, XOR, NOR etc) should have the appropriate circuit diagram on thier block, for easy identification.
Blueprints - There should be a menu with descriptions and the architecture of all circuits, regardless if the user has completed the accompanying level.

Levels
    When levels are completed the circuit is unlocked as a usable component.
NOT
AND
OR
XOR
XNOR
MUX 2:1
MUX 4:1
HALF ADDER
FULL ADDER
RIPPLE CARRY
KOGE STONE
SEQUENTIAL CIRCUITS such as registers, flip flops,sr latchs

Add a computer mascot named bit
He should provide the user with hints when they are stuck, of increasing utility.

Levels should also feature a truth table that records the expected output as well as the output of the current inputs.
