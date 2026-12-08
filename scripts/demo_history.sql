-- ---- Academic history: students now in semester 3 already have semester 1 and 2 on record; semester-5 students have 1-4 ----
-- Every semester is its own set of subjects, exams and marks (past, published), so each student has a different record per semester.
-- (no current teacher and no weekly periods: these semesters are finished, so they never reach a timetable or a professor's class list)
INSERT INTO subjects (dept_id, code, name, semester, credits, professor_id, weekly_periods, taught_by)
SELECT d.id, v.code, v.name, v.sem, v.cr, NULL, 0, (SELECT id FROM users WHERE login_id = 'EMP' || (1000 + ((d.id - 1) * 3 + v.p)))
FROM (VALUES
 ('CSE','CS101','Programming in C',1,4,1),('CSE','CS102','Engineering Mathematics I',1,4,2),('CSE','CS103','Digital Logic',1,3,3),('CSE','CS104','Communication Skills',1,3,1),
 ('CSE','CS201','Object Oriented Programming',2,4,2),('CSE','CS202','Engineering Mathematics II',2,4,3),('CSE','CS203','Computer Organization',2,3,1),('CSE','CS204','Environmental Studies',2,3,2),
 ('CSE','CS401','Algorithms',4,4,3),('CSE','CS402','Theory of Computation',4,4,1),('CSE','CS403','Computer Architecture',4,3,2),('CSE','CS404','Probability & Statistics',4,3,3),
 ('ECE','EC101','Basic Electrical Engineering',1,4,1),('ECE','EC102','Engineering Mathematics I',1,4,2),('ECE','EC103','Engineering Physics',1,3,3),('ECE','EC104','Communication Skills',1,3,1),
 ('ECE','EC201','Electronic Devices',2,4,2),('ECE','EC202','Engineering Mathematics II',2,4,3),('ECE','EC203','Circuit Analysis',2,3,1),('ECE','EC204','Environmental Studies',2,3,2),
 ('ECE','EC401','Microprocessors',4,4,3),('ECE','EC402','Control Systems',4,4,1),('ECE','EC403','Electromagnetic Theory',4,3,2),('ECE','EC404','Probability & Random Processes',4,3,3),
 ('ME','ME101','Engineering Graphics',1,4,1),('ME','ME102','Engineering Mathematics I',1,4,2),('ME','ME103','Engineering Physics',1,3,3),('ME','ME104','Communication Skills',1,3,1),
 ('ME','ME201','Engineering Mechanics',2,4,2),('ME','ME202','Engineering Mathematics II',2,4,3),('ME','ME203','Material Science',2,3,1),('ME','ME204','Environmental Studies',2,3,2),
 ('ME','ME401','Kinematics of Machines',4,4,3),('ME','ME402','Applied Thermodynamics',4,4,1),('ME','ME403','Metrology',4,3,2),('ME','ME404','Industrial Engineering',4,3,3)
) AS v(dcode, code, name, sem, cr, p)
JOIN departments d ON d.code = v.dcode;

-- Exams of the past semesters (Mid-Sem 30, University (Final) 70, Practical 50 for 4-credit subjects), all published
INSERT INTO exams (name, subject_id, kind, exam_date, start_time, max_marks, published)
SELECT x.name, s.id, x.kind, current_date - (CASE s.semester WHEN 1 THEN 540 WHEN 2 THEN 360 ELSE 180 END) - x.off, '10:00', x.mx, true
FROM subjects s CROSS JOIN (VALUES ('Mid-Sem','midterm',30,30,4),('University (Final) Exam','endsem',70,0,4),('Practical','practical',50,-3,4)) AS x(name, kind, mx, off, mincr)
WHERE s.semester IN (1, 2, 4) AND s.kind = 'core' AND (x.kind <> 'practical' OR s.credits >= 4);

-- Marks for every student who has already passed through those semesters (varied but passing)
INSERT INTO marks (exam_id, student_id, marks)
SELECT e.id, sp.user_id,
       CASE e.kind WHEN 'midterm'  THEN 15 + abs(hashtext(sp.user_id::text || e.id::text || 'm')) % 15
                   WHEN 'endsem'   THEN 35 + abs(hashtext(sp.user_id::text || e.id::text || 'u')) % 36
                   ELSE                 28 + abs(hashtext(sp.user_id::text || e.id::text || 'p')) % 23 END
FROM exams e JOIN subjects s ON s.id = e.subject_id JOIN student_profiles sp ON sp.dept_id = s.dept_id AND sp.semester > s.semester
WHERE s.semester <= 4 AND s.kind = 'core'
ON CONFLICT (exam_id, student_id) DO NOTHING;

-- Each finished semester: its academic year, the division the student was in, and that year's class teacher
INSERT INTO student_semester_history (student_id, semester, academic_year, division_name, mentor_id)
SELECT sp.user_id, g, (sp.batch_year + (g - 1) / 2) || '-' || right((sp.batch_year + (g - 1) / 2 + 1)::text, 2),
       COALESCE((SELECT name FROM divisions WHERE id = sp.division_id), 'A'),
       (SELECT id FROM users WHERE login_id = 'EMP' || (1000 + ((sp.dept_id - 1) * 3 + 1 + ((g + abs(hashtext(sp.user_id::text)) % 3) % 3))))
FROM student_profiles sp CROSS JOIN LATERAL generate_series(1, sp.semester - 1) g
ON CONFLICT DO NOTHING;
