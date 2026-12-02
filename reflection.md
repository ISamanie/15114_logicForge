Describe your process. At a high level, how did you go about creating this project?

I started by writing a spec with all the details of my project and all the must haves of my 
project, I did not write every little detail in there as I wanted to get a bare bones 
working version first. I then spent alot of time working on the UI as my project is meant to 
aid in learning a complex topic and I did not want the interface to interfere with that. This
took quite a while as the AI made some choices that made the game quite hard to interact with or 
was just clunky or disjointed with the rest of the UI.   

What AI tools and strategies did you use? What models did you choose, and were you using them in a browser chat, in something like Cursor, in the command line, etc? Did you use an agentic process like in HW10, or something else?

I used mainly cursor to work on this and also used copilot to help me understand critical
sections of the code. But due to the time crunch and other coursework I was not able to read as 
much of the codebase as I would have liked.

Why did you make the choices above?
Time crunch + other coursework.


Where did AI get it wrong? Describe at least one time a tool was confidently incorrect, proposed something that couldn't work, or introduced a bug it then couldn't find, and what you did about it. Or, at the very least, tell us about something it did that you disagreed with and changed. These observations are what we use to build the class's shared best practices, so be specific.
What changed from your pre-113 approach? Compare your approach to how you might have approached the project before 15-113. What has changed, if anything? Do you feel more or less well-equipped to create projects like this within a reasonable time frame?

I noticed that there was some discrepancy with how the game was simulating signals and how the 
waveform viewer chose to display it, which brings up an issue our class mentioned during homework 
10, that being that the AI can't test cohesion of visual elements super well. In this case it 
implemented two similar features slightly differently as they pertained to different parts of the 
code ie simulation vs visualization, which I suspect is the reason for this discrepancy.

What might you do with this project with more time?
I would have liked to spend more time writing test cases, because as of now im not sure the 
simulator is working 100% correctly. I would also have liked to spend more time on the campaign 
missions, I added circuits that I had learned about in other classes but never fully delved into 
the small details, so being able to implement them here really helped make the architectures 
concrete.
