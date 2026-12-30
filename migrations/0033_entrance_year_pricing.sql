ALTER TABLE events ADD COLUMN fum_student_entrance_year INTEGER
  CHECK (fum_student_entrance_year IS NULL OR
    (pricing_mode='differentiated' AND fum_student_entrance_year BETWEEN 1300 AND 1500));

ALTER TABLE orders ADD COLUMN fum_student_entrance_year INTEGER
  CHECK (fum_student_entrance_year IS NULL OR
    (pricing_group='fum_student' AND fum_student_entrance_year BETWEEN 1300 AND 1500));
