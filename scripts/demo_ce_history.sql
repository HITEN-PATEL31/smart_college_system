-- ---- Computer Engineering: students now in semester 7 already have semesters 1-6 on record (published marks), so SPI and CPI can be shown ----
-- Semesters 1-3 are sample subjects (only 4-8 came from the syllabus folder); 4-6 use the real subjects loaded above.
-- Marks are for subjects the student took: every compulsory subject, and for each elective group the student's own pick(s).
INSERT INTO subjects (dept_id, code, name, semester, credits, professor_id, weekly_periods, taught_by)
SELECT d.id, v.code, v.name, v.sem, v.cr, NULL, 0,
       (SELECT mentor_id FROM divisions WHERE dept_id = d.id AND semester = 7 AND mentor_id IS NOT NULL ORDER BY name OFFSET (v.n % 3) LIMIT 1)
FROM (VALUES
 ('CE101-N','Mathematics - I',1,4,1),('CE102-N','Engineering Physics',1,4,2),('CE103-N','Programming for Problem Solving',1,5,3),('CE104-N','Basic Electrical Engineering',1,4,4),('CE105-N','Communication Skills',1,2,5),
 ('CE201-N','Mathematics - II',2,4,6),('CE202-N','Engineering Chemistry',2,4,7),('CE203-N','Data Structures',2,5,8),('CE204-N','Digital Electronics',2,4,9),('CE205-N','Environmental Science',2,2,10),
 ('CE301-N','Discrete Mathematics',3,4,11),('CE302-N','Object Oriented Programming',3,5,12),('CE303-N','Computer Organization',3,4,13),('CE304-N','Database Management Systems',3,5,14),('CE305-N','Probability & Statistics',3,3,15)
) AS v(code, name, sem, cr, n) JOIN departments d ON d.code = 'CE'
ON CONFLICT DO NOTHING;

-- Mid-Sem 30 + University (Final) 70, plus a 50-mark practical for subjects of 4+ credits; all published, dated by semester
INSERT INTO exams (name, subject_id, kind, exam_date, start_time, max_marks, published)
SELECT x.name, s.id, x.kind, current_date - (7 - s.semester) * 180 - x.off, '10:00', x.mx, true
FROM subjects s JOIN departments d ON d.id = s.dept_id AND d.code = 'CE'
CROSS JOIN (VALUES ('Mid-Sem','midterm',30,30),('University (Final) Exam','endsem',70,0),('Practical','practical',50,-3)) AS x(name, kind, mx, off)
WHERE s.semester BETWEEN 1 AND 6 AND (x.kind <> 'practical' OR s.credits >= 4)
  AND NOT EXISTS (SELECT 1 FROM exams e WHERE e.subject_id = s.id AND e.kind = x.kind);

-- Marks: each student has their own level (about 52-92 %), each subject and exam a little spread; every component passes
INSERT INTO marks (exam_id, student_id, marks)
SELECT e.id, sp.user_id,
       round(e.max_marks * greatest(42, least(98,
         52 + abs(hashtext(sp.user_id::text)) % 41 + (abs(hashtext(sp.user_id::text || s.id::text)) % 15 - 7) + (abs(hashtext(sp.user_id::text || e.id::text)) % 9 - 4))) / 100.0)
FROM student_profiles sp
JOIN departments d ON d.id = sp.dept_id AND d.code = 'CE' AND sp.semester = 7
JOIN subjects s ON s.dept_id = d.id AND s.semester BETWEEN 1 AND 6
JOIN exams e ON e.subject_id = s.id
LEFT JOIN elective_groups g ON g.id = s.group_id
WHERE s.group_id IS NULL
   OR (SELECT count(*) FROM subjects s2 WHERE s2.group_id = s.group_id AND abs(hashtext(sp.user_id::text || s2.id::text)) < abs(hashtext(sp.user_id::text || s.id::text))) < g.pick_count
ON CONFLICT (exam_id, student_id) DO NOTHING;

-- Each finished semester: academic year, division and class teacher of that time
INSERT INTO student_semester_history (student_id, semester, academic_year, division_name, mentor_id)
SELECT sp.user_id, g, (sp.batch_year + (g - 1) / 2) || '-' || right((sp.batch_year + (g - 1) / 2 + 1)::text, 2), dv.name, dv.mentor_id
FROM student_profiles sp JOIN departments d ON d.id = sp.dept_id AND d.code = 'CE' AND sp.semester = 7
JOIN divisions dv ON dv.id = sp.division_id CROSS JOIN generate_series(1, 6) g
ON CONFLICT DO NOTHING;
