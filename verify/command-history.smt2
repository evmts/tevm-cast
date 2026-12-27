; EventListeners.runButton promotes the selected command: filter it out,
; unshift it, and slice(0, 10). Model reachable, duplicate-free dropdowns
; (initially ["cast --help"]), separately from Storage's last-100 window.
; p = n denotes a new command. Treat n as its temporary source position.
(set-logic QF_LIA)
(declare-const n Int)
(declare-const p Int)
(declare-const i Int)
(declare-const j Int)
(assert (and (<= 0 n) (<= n 10) (<= 0 p) (<= p n)))

(define-fun size ((len Int) (pos Int)) Int
  (ite (and (= pos len) (< len 10)) (+ len 1) len))
; A promoted entry passes all entries before it. Entries after it stay put.
(define-fun rank ((old Int) (pos Int)) Int
  (ite (= old pos) 0 (ite (< old pos) (+ old 1) old)))
; Independently index into the output of unshift and filter.
(define-fun source ((out Int) (pos Int)) Int
  (ite (= out 0) pos (ite (< (- out 1) pos) (- out 1) out)))
(define-fun inRange ((k Int) (len Int)) Bool (and (<= 0 k) (< k len)))
(define-fun len () Int (size n p))

; The promoted command is first even when starting from empty.
(push)
(assert (not (and (<= 1 len) (<= len 10) (= (source 0 p) p))))
(check-sat)
(pop)
; Every output slot refers to a legitimate input and the inverse mapping
; recovers its unique position, so no two slots can refer to one source.
(push)
(assert (inRange j len))
(assert (not (and (or (= (source j p) p) (inRange (source j p) n))
                  (= (rank (source j p) p) j))))
(check-sat)
(pop)
; Repeating the same command leaves every slot unchanged.
(push)
(assert (inRange j len))
(assert (not (and (= (size len 0) len) (= (source j 0) j))))
(check-sat)
(pop)
; The only lost input is the oldest when adding a new command at capacity.
(assert (inRange i n))
(push)
(assert (and (= n 10) (= p n) (= i 9)))
(check-sat) ; witness for eviction
(pop)
(push)
(assert (not (= (not (inRange (rank i p) len)) (and (= n 10) (= p n) (= i 9)))))
(check-sat)
(pop)
; Every retained old entry can be recovered at its predicted rank.
(assert (inRange (rank i p) len))
(push)
(assert (not (= (source (rank i p) p) i)))
(check-sat)
(pop)
; All retained entries except the selected command keep their relative order.
(assert (and (inRange j n) (inRange (rank j p) len) (< i j) (distinct i p j)))
(check-sat) ; witness for the strongest domain
(assert (not (< (rank i p) (rank j p))))
(check-sat)
