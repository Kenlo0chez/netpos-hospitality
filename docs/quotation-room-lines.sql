-- Additive change: existing single-room quotations retain NULL here.
-- Every new quote's complete set of rooms is saved atomically with its header.
ALTER TABLE public.quotations
  ADD COLUMN IF NOT EXISTS room_lines jsonb;

COMMENT ON COLUMN public.quotations.room_lines IS
  'Ordered room lines for a quotation; NULL represents a historical single-room quote. Rates are VAT-inclusive.';

-- New writes must contain an array, and an empty group is not valid.
ALTER TABLE public.quotations
  ADD CONSTRAINT quotations_room_lines_array_check
  CHECK (
    CASE WHEN room_lines IS NULL THEN true
         WHEN jsonb_typeof(room_lines) = 'array' THEN jsonb_array_length(room_lines) > 0
         ELSE false
    END
  );
