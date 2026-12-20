import Swal from 'sweetalert2';
import withReactContent from 'sweetalert2-react-content';

const MySwal = withReactContent(Swal);

// Base options for dark theme that matches the app
const baseOptions = {
    background: '#0a0f1c', // Card bg
    color: '#f8fafc',      // Foreground
    customClass: {
        popup: 'border border-cyan-900/30 rounded-2xl shadow-[0_0_50px_rgba(6,182,212,0.1)]',
        title: 'text-foreground font-display font-bold',
        htmlContainer: 'text-muted-foreground font-ibm',
        confirmButton: 'bg-cyan-600 hover:bg-cyan-500 text-white rounded-xl px-5 py-2.5 font-bold transition-colors',
        cancelButton: 'bg-muted hover:bg-muted/80 text-foreground rounded-xl px-5 py-2.5 font-bold transition-colors border border-border',
        denyButton: 'bg-rose-600 hover:bg-rose-500 text-white rounded-xl px-5 py-2.5 font-bold transition-colors',
        actions: 'gap-3'
    },
    buttonsStyling: false,
};

export const showSuccess = (title: string, text?: string) => {
    return MySwal.fire({
        ...baseOptions,
        icon: 'success',
        iconColor: '#10b981', // emerald-500
        title,
        text,
        timer: 3000,
        showConfirmButton: false,
        toast: true,
        position: 'top-end',
    });
};

export const showError = (title: string, text?: string) => {
    return MySwal.fire({
        ...baseOptions,
        icon: 'error',
        iconColor: '#f43f5e', // rose-500
        title,
        text,
        timer: 4000,
        showConfirmButton: false,
        toast: true,
        position: 'top-end',
    });
};

export const showWarning = (title: string, text?: string) => {
    return MySwal.fire({
        ...baseOptions,
        icon: 'warning',
        iconColor: '#f59e0b', // amber-500
        title,
        text,
        timer: 7000,
        showConfirmButton: false,
        toast: true,
        position: 'top-end',
    });
};

/** A dangerous action confirmed by typing a word (a branch's name): the button stays refused
 *  until the text matches, so a slip of the mouse cannot do it. */
export const showTypedConfirm = async (title: string, text: string, mustType: string, confirmText: string = 'تأكيد') => {
    const want = mustType.trim().replace(/\s+/g, ' ');
    const result = await MySwal.fire({
        ...baseOptions,
        icon: 'warning',
        iconColor: '#f43f5e',
        title,
        text,
        input: 'text',
        inputLabel: `للتأكيد اكتب: ${want}`,
        inputPlaceholder: want,
        inputAttributes: { autocomplete: 'off', dir: 'auto' },
        showCancelButton: true,
        confirmButtonText: confirmText,
        cancelButtonText: 'إلغاء',
        preConfirm: (value: string) => {
            if ((value || '').trim().replace(/\s+/g, ' ') !== want) {
                Swal.showValidationMessage('النص غير مطابق.');
                return false;
            }
            return true;
        },
        customClass: {
            ...baseOptions.customClass,
            input: 'input-field mx-6 w-auto',
            confirmButton: 'bg-rose-600 hover:bg-rose-500 text-white rounded-xl px-5 py-2.5 font-bold transition-colors',
        },
    });
    return result.isConfirmed;
};

export const showConfirm = async (title: string, text: string, confirmText: string = 'تأكيد', isDanger: boolean = false) => {
    const result = await MySwal.fire({
        ...baseOptions,
        icon: 'warning',
        iconColor: isDanger ? '#f43f5e' : '#eab308',
        title,
        text,
        showCancelButton: true,
        confirmButtonText: confirmText,
        cancelButtonText: 'إلغاء',
        customClass: {
            ...baseOptions.customClass,
            confirmButton: isDanger 
                ? 'bg-rose-600 hover:bg-rose-500 text-white rounded-xl px-5 py-2.5 font-bold transition-colors'
                : baseOptions.customClass.confirmButton
        }
    });
    return result.isConfirmed;
};
