/*
 * Pico 2 W / WH: RP2350 Arm Secure executable, 4 MiB external XIP flash.
 *
 * cortex-m-rt's link.x includes this file; build.rs places it on the linker
 * search path. Section INSERTs extend that runtime layout rather than replace it.
 * Addresses below are CPU-visible addresses, not flash-driver byte offsets.
 */
MEMORY {
    /* Firmware owns the first 4064 KiB; the final 32 KiB belongs to settings. */
    FLASH : ORIGIN = 0x10000000, LENGTH = 4064K
    /*
     * Configuration only: sequential-storage in src/storage.rs uses the same
     * boundary. No output sections are assigned here. Keep firmware loads and
     * flashing erases out of this region; never enlarge FLASH into it.
     */
    STORAGE : ORIGIN = 0x103F8000, LENGTH = 32K
    /*
     * Main SRAM is striped across physical banks 0-7. The single 128 KiB capture
     * buffer and other statics live here. flip-link relocates statics to the top
     * of this region and leaves the descending core 0 stack below them.
     */
    RAM : ORIGIN = 0x20000000, LENGTH = 512K
    /*
     * Direct-mapped physical banks 8 and 9 complete the RP2350's 520 KiB SRAM.
     * SRAM4/SRAM5 are retained linker-region names, not physical bank numbers.
     * No application sections or core 1 stack are currently assigned to them.
     */
    SRAM4 : ORIGIN = 0x20080000, LENGTH = 4K
    SRAM5 : ORIGIN = 0x20081000, LENGTH = 4K
}

SECTIONS {
    /*
     * Boot ROM image definition supplied by Embassy RP's secure executable
     * metadata. Keep it after the vectors and within the first 4 KiB of XIP
     * flash, where the RP2350 Boot ROM and picotool can discover it. KEEP is
     * required because the CPU does not reference these records as code/data.
     */
    .start_block : ALIGN(4)
    {
        __start_block_addr = .;
        KEEP(*(.start_block));
        KEEP(*(.boot_info));
    } > FLASH
} INSERT AFTER .vector_table;

/* Preserve runtime code alignment after variable-sized boot/binary-info metadata. */
_stext = ALIGN(ADDR(.start_block) + SIZEOF(.start_block), 8);

SECTIONS {
    /*
     * Optional picotool binary-information entries. The boundary symbols allow
     * metadata headers to describe the complete table, including its padding.
     * Entries must survive section garbage collection even when unreferenced.
     */
    .bi_entries : ALIGN(4)
    {
        __bi_entries_start = .;
        KEEP(*(.bi_entries));
        . = ALIGN(4);
        __bi_entries_end = .;
    } > FLASH
} INSERT AFTER .text;

SECTIONS {
    /*
     * Optional trailing RP2350 image metadata. Insert after the runtime's final
     * RAM section in script order, but allocate this block in FLASH. This keeps
     * a retained end block after the image's initialized-data load contents.
     * Its presence does not mean this firmware is signed or authenticated.
     */
    .end_block : ALIGN(4)
    {
        __end_block_addr = .;
        KEEP(*(.end_block));
    } > FLASH
} INSERT AFTER .uninit;

/* Relative links used by RP2350 image-block metadata when emitted. */
PROVIDE(start_to_end = __end_block_addr - __start_block_addr);
PROVIDE(end_to_start = __start_block_addr - __end_block_addr);

/*
 * Stack layout: flip-link first performs an ordinary link to size RAM sections,
 * then links again with a narrowed RAM region at the top of physical SRAM.
 *
 * Initial pass:  [statics ... __euninit] [stack ... 0x20080000]
 * Final pass:    [0x20000000 ... stack] [ORIGIN(RAM) ... statics ... 0x20080000]
 *
 * _stack_start is the initial descending SP; _stack_end is its lower boundary,
 * also used by Embassy's core 0 stack guard. PROVIDE lets flip-link override
 * both symbols. LLD evaluates ASSERTs before flip-link's trailing --defsym
 * overrides, so defaults must already match the layout of each linking pass.
 * ABSOLUTE keeps the initial lower boundary independent of a section offset.
 */
PROVIDE(_stack_start = ORIGIN(RAM) == 0x20000000
    ? ORIGIN(RAM) + LENGTH(RAM) : ORIGIN(RAM));
PROVIDE(_stack_end = ORIGIN(RAM) == 0x20000000
    ? ABSOLUTE(__euninit) : 0x20000000);
/* Link-time minimum only: this is not a measurement of worst-case stack use. */
_minimum_stack_size = 16K;

/* Flash geometry and erase-aligned persistence boundary: match storage.rs. */
ASSERT(ORIGIN(FLASH) == 0x10000000 && LENGTH(FLASH) + LENGTH(STORAGE) == 4096K,
    "Pico 2 WH requires the configured 4 MiB XIP flash region");
ASSERT(ORIGIN(STORAGE) == ORIGIN(FLASH) + LENGTH(FLASH)
    && ORIGIN(STORAGE) + LENGTH(STORAGE) == 0x10400000,
    "Persistent storage must occupy the last 32 KiB without firmware overlap");
ASSERT(ORIGIN(STORAGE) == 0x103F8000 && LENGTH(STORAGE) == 32K
    && (ORIGIN(STORAGE) % 4096) == 0 && (LENGTH(STORAGE) % 4096) == 0,
    "Persistent storage must match storage.rs and be erase aligned");
/* Boot discoverability and retained metadata must hold in both feature builds. */
ASSERT(ADDR(.vector_table) == ORIGIN(FLASH),
    "The vector table must start at the XIP flash origin");
ASSERT(SIZEOF(.start_block) >= 20 && (ADDR(.start_block) % 4) == 0,
    "RP2350 boot image definition is missing or misaligned");
ASSERT(ADDR(.start_block) + SIZEOF(.start_block) <= ORIGIN(FLASH) + 4096,
    "The complete RP2350 boot image definition must be in the first 4 KiB");
ASSERT(_stext >= ADDR(.start_block) + SIZEOF(.start_block),
    "Code must not overlap the RP2350 boot image definition");
/* .data executes from RAM but its initializer consumes firmware flash space. */
ASSERT(LOADADDR(.data) + SIZEOF(.data) <= ORIGIN(FLASH) + LENGTH(FLASH),
    "The initialized data load image exceeds external flash");
ASSERT(ADDR(.end_block) + SIZEOF(.end_block) <= ORIGIN(FLASH) + LENGTH(FLASH),
    "The firmware image exceeds external flash");
/* Accept either sizing-pass or flipped stack ordering, never overlap. */
ASSERT(__sdata >= ORIGIN(RAM) && __euninit <= ORIGIN(RAM) + LENGTH(RAM),
    "Application data and capture buffers must remain inside main SRAM");
/* flip-link moves statics up and overrides both stack symbols on its final pass. */
ASSERT(_stack_end >= 0x20000000 && _stack_start <= 0x20080000
    && (_stack_end >= __euninit || _stack_start <= __sdata),
    "The core 0 stack must not overlap static allocations or exceed main SRAM");
ASSERT(_stack_start >= _stack_end + _minimum_stack_size,
    "Reserve at least 16 KiB for the core 0 stack");
/* Named SRAM regions must stay disjoint within the physical 520 KiB map. */
ASSERT(ORIGIN(RAM) + LENGTH(RAM) <= ORIGIN(SRAM4),
    "Main SRAM overlaps the auxiliary SRAM banks");
ASSERT(ORIGIN(SRAM4) + LENGTH(SRAM4) <= ORIGIN(SRAM5),
    "Auxiliary SRAM banks overlap");
ASSERT(ORIGIN(SRAM5) + LENGTH(SRAM5) <= 0x20082000,
    "Auxiliary SRAM exceeds the RP2350 520 KiB SRAM boundary");
