// Example spec. Colours: o input/human, b model, g data, y key idea, r checks, v feedback.
module.exports = {
  name: 'agent-rl-loop',
  draw({ box, arr }) {
    box('t', 40, 190, 170, 80, 'task\npost + time', 'o');
    box('m', 300, 190, 220, 80, 'model\nthink, search, answer', 'b');
    box('s', 300, 20, 220, 80, 'frozen search\nsame results each time', 'g');
    box('g', 620, 190, 190, 80, '8 answers\nsame task', 'b');
    box('h', 900, 190, 210, 80, 'hard rules\nfail = lowest score', 'r');
    box('c', 1200, 190, 230, 80, 'score each claim\n+ check citations', 'y');
    box('a', 1530, 190, 220, 80, 'compare in group\nbeat the average?', 'v');
    box('w', 1200, 20, 230, 80, 'human reads top scores\nfind cheating', 'o');

    arr('t', 'r', 'm', 'l');
    arr('m', 't', 's', 'b', { both: true });
    arr('m', 'r', 'g', 'l');
    arr('g', 'r', 'h', 'l');
    arr('h', 'r', 'c', 'l');
    arr('c', 'r', 'a', 'l');
    // Feedback paths: dashed, routed around the main flow.
    arr('c', 't', 'w', 'b', { dash: true, c: 'v' });
    arr('w', 'l', 'h', 't', { dash: true, c: 'v', sharp: true, via: [[1005, 60]], t: 'fix rules', tx: 1065, ty: 35 });
    arr('a', 'b', 'm', 'b', { sharp: true, via: [[1640, 360], [410, 360]], t: 'update model: do more of what beat the average', tx: 820, ty: 370 });
  },
};
