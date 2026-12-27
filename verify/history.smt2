; Indices of Storage.setStoredHistory's last-100 window. The accompanying
; Storage.test.ts exercises this model against real reads and writes.
(set-logic QF_LIA)
(define-fun drop ((n Int)) Int (ite (> n 100) (- n 100) 0))
(define-fun size ((n Int)) Int (- n (drop n)))
(define-fun source ((n Int) (i Int)) Int (+ (drop n) i))
(declare-const n Int)
(declare-const m Int)
(declare-const i Int)
(declare-const j Int)
(assert (and (>= n 0) (>= m 0)))
; Size bounds and exact preservation below the limit.
(push)
(assert (not (and (<= 0 (size n)) (<= (size n) 100)
                  (=> (<= n 100) (= (size n) n)))))
(check-sat)
(pop)
; Repeated saves do not cause any further eviction.
(push)
(assert (not (= (drop (size n)) 0)))
(check-sat)
(pop)
; With a second batch, composing both evictions selects precisely
; the same first retained element as one combined write.
(push)
(assert (not (= (+ (drop n) (drop (+ (size n) m))) (drop (+ n m)))))
(check-sat)
(pop)
; Appending one item when full evicts exactly one old item.
(push)
(assert (>= n 100))
(assert (not (= (drop (+ n 1)) (+ 1 (drop n)))))
(check-sat)
(pop)
; Every nonempty history keeps the latest entry.
(push)
(assert (> n 0))
(assert (not (= (source n (- (size n) 1)) (- n 1))))
(check-sat)
(pop)
; Each output index refers to an original entry.
(assert (and (<= 0 i) (< i (size n))))
(push)
(assert (not (and (<= 0 (source n i)) (< (source n i) n))))
(check-sat)
(pop)
; No reordering or gaps, even for histories with repeated commands.
(assert (and (< i j) (< j (size n))))
(check-sat) ; witness for the strongest domain
(assert (not (= (- (source n j) (source n i)) (- j i))))
(check-sat)
