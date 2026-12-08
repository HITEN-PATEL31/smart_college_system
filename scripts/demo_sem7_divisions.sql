-- Divisions A-G, P, Q with a class teacher each
INSERT INTO divisions (dept_id, semester, name, mentor_id)
SELECT d.id, 7, v.n, (SELECT id FROM users WHERE login_id = 'EMP' || (2000 + v.i))
FROM departments d, (VALUES ('A',1),('B',2),('C',3),('D',4),('E',5),('F',6),('G',7),('P',8),('Q',9)) v(n, i) WHERE d.code = 'CE';
-- who teaches the compulsory subjects in each division: rotates over the nine faculty
INSERT INTO subject_division_professors (subject_id, division_id, professor_id, assigned_by)
SELECT s.id, dv.id, (SELECT id FROM users WHERE login_id = 'EMP' || (2000 + 1 + ((v.i + s.id) % 9))), (SELECT id FROM users WHERE login_id = 'admin')
FROM subjects s JOIN divisions dv ON dv.dept_id = s.dept_id AND dv.semester = s.semester
JOIN (VALUES ('A',0),('B',1),('C',2),('D',3),('E',4),('F',5),('G',6),('P',7),('Q',8)) v(n, i) ON v.n = dv.name
WHERE s.semester = 7 AND s.kind = 'core' AND s.weekly_periods > 0 AND s.dept_id = (SELECT id FROM departments WHERE code = 'CE');

