LogicForge
Is a web game  for creating and learning about digital circuits. The game features a campaign 
which walks users through levels of increasing difficulty meant to familiarilize users with logic 
design, starting from the most fundamental logic gates NAND and NOR and progressing to 
arithmetic, sequential and finally a small cpu core. The game adds a small computer mascot named 
"Bit" who is there to help users complete the current level by providing users with hints. The 
game also features a blueprint database which has all of the campaign circuits in case the user 
needs help completing a level, I plan on adding more circuits to this databse to allow users to 
explore more functions. There is also a sandbox mode that lets users create/save/port their own 
systems, along with a waveform viewer for viewing how signals change across the simulation for 
debugging and importing their own signals in an easier format(.csv). The webpage runs a seperate 
webworker to run the simulation of the circuit and run the main webgl code on a seperate thread, 
this is done to allow visuals to update correctly when simulating large circuits.




Instructions to run LogicForge
My project is also accessible via my portfolio, hosted on github pages.
This describes how I tested it during development vvv.
Open powershell in the folder containing package.json and serve.mjs, then run 
    node serve.mjs
Now you can leave the terminal and open http://localhost:4174/ in your browser. The app should start with the campaign opened up, with links to the other parst of the game ie the sandox or blueprint database.
AI was used to write the majority of the code in this repo, that includes the app itself and the 
testing infrastructure. GPT-6.2 Sol, Gemini 4 Neon, and  Github Copilot were all used for the development of this project.