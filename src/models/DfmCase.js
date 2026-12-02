import { calculateNcDate, formatDynamicDate, formatDateIsoLocal, isSameDate, isNearMajorHolidayCluster, findNearMajorHolidayCluster } from '../utils/dateUtils';

class DfmCase {
    constructor(data = {}, settings = null) {
        // Copy all properties to allow arbitrary metadata storage
        Object.assign(this, data);

        // Store settings inside the instance if provided
        if (settings) {
            this.settings = settings;
        }

        this.id = data.id || '';
        this.title = data.title || 'New Case';
        this.SLA = data.SLA || 'Met';
        this.stages = data.stages || [];
        this.createdAt = data.createdAt || null;
        this.updatedAt = data.updatedAt || null;
        this.resolvedAt = data.resolvedAt || null;

        // Internal state for UI shortcuts (Persisted for seamless experience)
        this.activeStageId = data.activeStageId || (this.stages && this.stages.length > 0 ? this.stages[0].id : null);
        this.activeStepId = data.activeStepId || (this.activeStageId ? (Array.isArray(this.activeStage?.steps) ? 'step-0' : 'llm') : null);

        // Determine base Lic once at initialization if not explicitly set
        if (!data.Lic) {
            let isPro = false;
            const checkServName = (obj) => obj && obj.servName && /professional|office\s*technical\s*support/i.test(obj.servName);

            if (checkServName(this)) {
                isPro = true;
            } else if (this.stages) {
                isPro = this.stages.some(stage =>
                    checkServName(stage) || (stage.steps && stage.steps.some(checkServName))
                );
            }
            this.Lic = isPro ? 'Pro' : 'Pre';
        } else {
            this.Lic = data.Lic;
        }
    }

    /**
     * Get the currently active stage object
     */
    get activeStage() {
        if (!this.activeStageId) return null;
        return this.stages.find(s => s.id === this.activeStageId) || null;
    }

    /**
     * Get the shortcut to the currently active step (if any)
     */
    get activeStep() {
        if (!this.activeStage) return null;
        if (!this.activeStepId) return null;
        if (this.activeStepId.startsWith('step-')) {
            const index = parseInt(this.activeStepId.split('-')[1]);
            return this.activeStage.steps ? this.activeStage.steps[index] : null;
        }
        return null;
    }

    /**
     * Get the active stage with all step variables merged (read-only, not persisted).
     * Useful for templates that need to access variables from other steps in the same stage.
     */
    get activeStageContext() {
        const stage = this.activeStage;
        if (!stage) return null;
        const merged = { ...stage };
        if (Array.isArray(stage.steps)) {
            stage.steps.forEach(s => {
                Object.keys(s).forEach(k => {
                    if (s[k] !== undefined) merged[k] = s[k];
                });
            });
        }
        return merged;
    }

    /**
     * Compute target time from sampledAt and SLA time
     */
    getFormattedSLA() {
        if (!this.SLA || !this.sampledAt) return 'Met';
        const slaStrClean = String(this.SLA).trim();
        if (slaStrClean === 'Expired') return 'Expired';
        const isValidFormat = /^(\d+\s*[dhms]\s*)+$/i.test(slaStrClean);
        if (!isValidFormat) return 'Met';

        const dMatch = slaStrClean.match(/(\d+)\s*d/i);
        const hMatch = slaStrClean.match(/(\d+)\s*h/i);
        const mMatch = slaStrClean.match(/(\d+)\s*m/i);
        const sMatch = slaStrClean.match(/(\d+)\s*s/i);

        const d = dMatch ? parseInt(dMatch[1], 10) : 0;
        const h = hMatch ? parseInt(hMatch[1], 10) : 0;
        const m = mMatch ? parseInt(mMatch[1], 10) : 0;
        const s = sMatch ? parseInt(sMatch[1], 10) : 0;

        if (d === 0 && h === 0 && m === 0 && s === 0) return 'Met';

        const sampledDate = new Date(this.sampledAt);
        if (isNaN(sampledDate.getTime())) return 'Met';

        const totalMs = (d * 24 * 60 * 60 + h * 60 * 60 + m * 60 + s) * 1000;
        const targetDate = new Date(sampledDate.getTime() + totalMs);

        const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
        const dd = String(targetDate.getDate()).padStart(2, '0');
        const HH = String(targetDate.getHours()).padStart(2, '0');
        const MM = String(targetDate.getMinutes()).padStart(2, '0');

        return `${mm}/${dd} ${HH}:${MM}`;
    }

    /**
     * Render a string by replacing {{key}} with values from:
     * 0. System Templates (recursive)
     * 1. Dynamic NC Date formatting (prevNC, currentNC, nextNC)
     * 2. activeStep
     * 3. activeStage
     * 4. this (DfmCase)
     * 5. settings (injected)
     */
    render(text, depth = 0) {
        if (!text) return '';
        if (depth > 5) return text; // Prevent infinite recursion

        // 0. EJS Evaluation (runs at every recursion depth)
        let processedText = text;
        if (window.ejs) {
            try {
                // Construct context: Case Data + Stage Data + All Steps Data
                const context = { ...this.toJSON() };
                const stage = this.activeStage;
                if (stage) {
                    // Merge stage properties
                    Object.keys(stage).forEach(k => {
                        if (k !== 'steps') context[k] = stage[k];
                    });
                    // Merge all steps properties
                    if (Array.isArray(stage.steps)) {
                        stage.steps.forEach(s => {
                            Object.keys(s).forEach(k => {
                                if (s[k] !== undefined) context[k] = s[k];
                            });
                        });
                    }
                }
                // Add 'this' to context so methods/getters are still accessible
                context.this = this;

                // Add helper functions and flags for dates
                context.isSameDate = isSameDate;
                context.isSendAtSameAsNC = isSameDate(stage?.nc, stage?.sendAt || stage?.nc);

                // Inject major holiday proximity flag
                // Uses current stage's sendAt (or currentNC) as the reference date
                const holidays = this.settings?.Holidays || [];
                const holidayRefDate = stage?.sendAt
                    ? new Date(stage.sendAt)
                    : stage?.nc ? new Date(stage.nc) : new Date();
                const nearCluster = findNearMajorHolidayCluster(holidayRefDate, holidays);
                context.isNearHoliday = !!nearCluster;
                if (nearCluster) {
                    const resume = new Date(nearCluster.end);
                    resume.setDate(resume.getDate() + 1);
                    context.holidayStart = formatDynamicDate(nearCluster.start, '_YXL');
                    context.holidayEnd = formatDynamicDate(nearCluster.end, '_YXL');
                    context.holidayResume = formatDynamicDate(resume, '_YXL');
                }
                context.isNearHolidayCluster = (days, minDays) =>
                    isNearMajorHolidayCluster(holidayRefDate, holidays, { warningDaysBefore: days, minClusterDays: minDays });

                // Add formatted SLA variables
                context.slaOrg = this.SLA || '';
                context.SLA = this.getFormattedSLA();

                // Inject currentAction mappings for Status and Actor
                let currentActionVal = context.currentAction;
                if (!currentActionVal && stage && Array.isArray(stage.steps)) {
                    for (let i = stage.steps.length - 1; i >= 0; i--) {
                        if (stage.steps[i].currentAction) {
                            currentActionVal = stage.steps[i].currentAction;
                            break;
                        }
                    }
                }
                if (currentActionVal) {
                    const actionMappings = {
                        'Troubleshooting': { Status: 'P', Actor: 'SE' },
                        'Pending cust info (Wait Data)': { Status: 'W', Actor: 'CX' },
                        'Pending Cust. Response': { Status: 'S', Actor: 'CX' },
                        'Wait For Cust. Confirm': { Status: 'S', Actor: 'CX' },
                        'Mitigated (Close)': { Status: 'C', Actor: 'SE' }
                    };
                    if (actionMappings[currentActionVal]) {
                        context.Status = actionMappings[currentActionVal].Status;
                        context.Actor = actionMappings[currentActionVal].Actor;
                    }
                }

                // Inject settings for EJS evaluation
                context.settings = this.settings || {};

                processedText = window.ejs.render(text, context, { openDelimiter: '{', closeDelimiter: '}' });
            } catch (e) {
                console.error('EJS Render Error:', e);
                // Fallback to original text if EJS fails
            }
        }

        return processedText.replace(/\{\{(.+?)\}\}/g, (match, key) => {
            const k = key.trim();

            // 0. Check System Templates (window.sysTemplates)
            if (window.sysTemplates && Array.isArray(window.sysTemplates)) {
                const sysTemp = window.sysTemplates.find(t => t.id === k);
                if (sysTemp && sysTemp.content) {
                    // Evaluate renderIf condition if present
                    if (sysTemp.renderIf) {
                        try {
                            const condition = new Function(`return ${sysTemp.renderIf}`).bind(this);
                            if (!condition()) {
                                return ''; // Render as empty string if condition fails
                            }
                        } catch (e) {
                            console.error(`Error evaluating renderIf for template ${sysTemp.id}:`, e);
                            return ''; // Safety fallback
                        }
                    }
                    return this.render(sysTemp.content, depth + 1);
                }
            }

            // 1. Dynamic NC/SendAt Date formatting (Support offset like nextNC+2_XL or sendAt-1)
            const ncMatch = k.match(/^(prevNC|prevSendAt|currentNC|nextNC|sendAt)([+-]\d+)?(_XS|_S|_L|_XL)?$/);
            if (ncMatch) {
                const type = ncMatch[1];
                const offset = parseInt(ncMatch[2]) || 0;
                const suffix = ncMatch[3] || '';

                let targetDate = null;
                if (type === 'prevNC') {
                    const idx = this.stages.findIndex(s => s.id === this.activeStageId);
                    if (idx > 0 && this.stages[idx - 1].nc) {
                        targetDate = new Date(this.stages[idx - 1].nc);
                    }
                } else if (type === 'prevSendAt') {
                    const idx = this.stages.findIndex(s => s.id === this.activeStageId);
                    if (idx > 0) {
                        const prevStage = this.stages[idx - 1];
                        if (prevStage.sendAt) {
                            targetDate = new Date(prevStage.sendAt);
                        } else if (prevStage.nc) {
                            targetDate = new Date(prevStage.nc);
                        }
                    }
                } else if (type === 'currentNC') {
                    if (this.activeStage && this.activeStage.nc) {
                        targetDate = new Date(this.activeStage.nc);
                    } else {
                        targetDate = new Date();
                    }
                } else if (type === 'nextNC') {
                    let baseDate = new Date();
                    // Priority: sendAt -> nc -> current date
                    if (this.activeStage && (this.activeStage.sendAt || this.activeStage.nc)) {
                        baseDate = new Date(this.activeStage.sendAt || this.activeStage.nc);
                    }
                    const adjDays = Number(this.activeStage?.adjDays) || 3;
                    targetDate = calculateNcDate(baseDate, adjDays, this.settings?.Holidays);
                } else if (type === 'sendAt') {
                    if (this.activeStage && (this.activeStage.sendAt || this.activeStage.nc)) {
                        targetDate = new Date(this.activeStage.sendAt || this.activeStage.nc);
                    } else {
                        targetDate = new Date();
                    }
                }

                if (targetDate) {
                    // Apply offset if requested
                    if (offset !== 0) {
                        targetDate = calculateNcDate(targetDate, offset, this.settings?.Holidays);
                    }
                    return formatDynamicDate(targetDate, suffix);
                } else {
                    return match; // Return original tag if value is not available
                }
            }

            // 2. Dynamic Lic formatting
            const licMatch = k.match(/^Lic(_S|_L|_XL)?$/);
            if (licMatch) {
                const suffix = licMatch[1] || '';
                const isPro = this.Lic === 'Pro';

                if (isPro) {
                    if (suffix === '_S') return 'Pro';
                    if (suffix === '_L') return 'Pro';
                    if (suffix === '_XL') return 'Professional';
                    return 'Pro'; // default
                } else {
                    // Pre (default)
                    if (suffix === '_S') return 'Pre';
                    if (suffix === '_L') return 'Unified';
                    if (suffix === '_XL') return 'Premier';
                    return 'Pre'; // default
                }
            }

            // 2.5. Stage Log (Previous Stages)
            const logMatch = k.match(/^stageLog(_Dot|_Dash)?$/);
            if (logMatch) {
                const suffix = logMatch[1];
                const activeIndex = this.stages.findIndex(s => s.id === this.activeStageId);
                if (activeIndex <= 0) return '';
                
                const prefix = suffix === '_Dot' ? '・' : (suffix === '_Dash' ? '- ' : '');
                const previousStages = this.stages.slice(0, activeIndex);
                const logLines = previousStages.map(stage => {
                    const targetDateStr = stage.sendAt || stage.nc;
                    if (!targetDateStr) return `${prefix}MM/DD ${stage.name}`; // Fallback
                    const targetDate = new Date(targetDateStr);
                    const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
                    const dd = String(targetDate.getDate()).padStart(2, '0');
                    return `${prefix}${mm}/${dd} ${stage.name}`;
                });

                return logLines.join('\n');
            }

            // 2.6. Close Type variations
            if (k === 'closeType_Str' || k === 'closeType_YN') {
                let closeType = null;
                const step = this.activeStep;
                if (step && step.closeType !== undefined) {
                    closeType = step.closeType;
                } else {
                    const stage = this.activeStage;
                    if (stage && Array.isArray(stage.steps)) {
                        // Look through all steps in reverse order (newest first)
                        for (let i = stage.steps.length - 1; i >= 0; i--) {
                            if (stage.steps[i].closeType !== undefined) {
                                closeType = stage.steps[i].closeType;
                                break;
                            }
                        }
                    }
                }

                if (closeType === null) closeType = 'strike3'; // default to strike3
                const isApprove = (closeType === 'customerApprove');
                const isMistaken = (closeType === 'mistakenTicket');

                if (k === 'closeType_Str') {
                    if (isApprove) return 'お客様承認';
                    if (isMistaken) return '誤起票';
                    return 'Strike3';
                }
                if (k === 'closeType_YN') {
                    return (isApprove || isMistaken) ? 'Y' : 'N';
                }
            }

            // 2.7. Current Action mapping to Status & Actor
            if (k === 'Status' || k === 'Actor') {
                let currentAction = null;
                const step = this.activeStep;
                if (step && step.currentAction) {
                    currentAction = step.currentAction;
                } else if (this.activeStage && Array.isArray(this.activeStage.steps)) {
                    for (let i = this.activeStage.steps.length - 1; i >= 0; i--) {
                        if (this.activeStage.steps[i].currentAction) {
                            currentAction = this.activeStage.steps[i].currentAction;
                            break;
                        }
                    }
                }

                if (currentAction) {
                    const mappings = {
                        'Troubleshooting': { Status: 'P', Actor: 'SE' },
                        'Pending cust info (Wait Data)': { Status: 'W', Actor: 'CX' },
                        'Pending Cust. Response': { Status: 'S', Actor: 'CX' },
                        'Wait For Cust. Confirm': { Status: 'S', Actor: 'CX' },
                        'Mitigated (Close)': { Status: 'C', Actor: 'SE' }
                    };
                    if (mappings[currentAction] && mappings[currentAction][k]) {
                        return mappings[currentAction][k];
                    }
                }
            }

            // 2.8. Resolution Date variations
            if (k === 'resolutionDays' || k === 'isResolvedWithin14Days_YN') {
                if (this.stages && this.stages.length > 0) {
                    const firstStage = this.stages[0];
                    const activeStage = this.activeStage || this.stages[this.stages.length - 1];
                    
                    if ((firstStage.sendAt || firstStage.nc) && (activeStage.sendAt || activeStage.nc)) {
                        const firstDateStr = firstStage.sendAt || firstStage.nc;
                        const activeDateStr = activeStage.sendAt || activeStage.nc;
                        
                        const firstDate = new Date(firstDateStr);
                        const activeDate = new Date(activeDateStr);
                        
                        // Calculate difference in days (simple calculation, non-business days)
                        const diffTime = Math.abs(activeDate - firstDate);
                        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                        
                        if (k === 'resolutionDays') return diffDays;
                        if (k === 'isResolvedWithin14Days_YN') return diffDays <= 14 ? 'Y' : 'N';
                    }
                }
                if (k === 'resolutionDays') return '0';
                if (k === 'isResolvedWithin14Days_YN') return 'Y';
            }

            // 3. Dynamic Settings-based formatting
            if (this.settings) {
                if (k === 'mailTo') {
                    return Array.isArray(this.settings.MailList?.to) ? this.settings.MailList.to.join(', ') : '';
                }
                if (k === 'mailCc') {
                    return Array.isArray(this.settings.MailList?.cc) ? this.settings.MailList.cc.join(', ') : '';
                }
                if (k === 'dfmCc') {
                    return Array.isArray(this.settings.MailList?.ccDfM) ? this.settings.MailList.ccDfM.join(', ') : '';
                }
                if (k === 'nameWithKana') {
                    return this.settings.Editor?.nameWithKana || '';
                }
                if (k === 'familyName') {
                    return this.settings.Editor?.familyName || '';
                }
                if (k === 'agentEmail') {
                    return this.settings.Editor?.email || '';
                }
                if (k === 'mailToNames') {
                    const toList = this.settings.MailList?.to || [];
                    const coEditors = this.settings.CoEditors || [];
                    const editorEmail = this.settings.Editor?.email;
                    const names = toList
                        .filter(email => email !== editorEmail)
                        .map(email => {
                            const person = coEditors.find(e => e.email === email);
                            return person && person.familyName ? `${person.familyName}さん` : null;
                        })
                        .filter(Boolean);
                    return names.length > 0 ? names.join('、') : match;
                }
                if (k === 'agentAndLeaders') {
                    const ccDfmList = this.settings.MailList?.ccDfM || [];
                    const editor = this.settings.Editor;
                    const coEditors = this.settings.CoEditors || [];

                    const lines = ccDfmList.map(email => {
                        let person = null;
                        if (editor && editor.email === email) {
                            person = editor;
                        } else {
                            person = coEditors.find(e => e.email === email);
                        }

                        if (person) {
                            const ttl = person.ttl || '';
                            const nameWithKana = person.nameWithKana || '';
                            const extNum = person.extNum;
                            const personEmail = person.email || '';

                            let line = `【${ttl}】${nameWithKana}`;
                            // Only add extNum if it exists and is not empty string
                            if (extNum && extNum.trim() !== '') {
                                line += ` 内線番号 : ${extNum}`;
                            }
                            line += ` E-Mail : ${personEmail}`;
                            return line;
                        }
                        return null;
                    }).filter(Boolean);

                    return lines.length > 0 ? lines.join('\r\n') : match;
                }
            }

            // 4. Check activeStep
            const step = this.activeStep;
            if (step && step[k] !== undefined) return step[k];

            // 3. Check activeStage and all its steps
            const stage = this.activeStage;
            if (stage) {
                // Check stage root properties first
                if (stage[k] !== undefined) return stage[k];

                // Merge all steps in the stage into a single dummy object and check
                if (Array.isArray(stage.steps)) {
                    let combinedSteps = {};
                    stage.steps.forEach(s => {
                        Object.keys(s).forEach(k => {
                            if (s[k] !== undefined) combinedSteps[k] = s[k];
                        });
                    });
                    if (combinedSteps[k] !== undefined) return combinedSteps[k];
                }
            }

            // 4. Check DfmCase
            if (k === 'slaOrg') return this.SLA || '';
            if (k === 'SLA') return this.getFormattedSLA();
            if (this[k] !== undefined && typeof this[k] !== 'function') return this[k];

            // 5. Check injected Settings
            if (this.settings && this.settings[k] !== undefined) return this.settings[k];

            // Return original if not found
            return match;
        });
    }

    /**
     * Serialize to plain object for localStorage
     */
    toJSON() {
        const json = { ...this };
        // We can keep everything, or filter out specific internal properties if needed.
        // For now, let's keep it simple and return everything.
        return json;
    }

    /**
     * Static helper to create instance from JSON
     */
    static fromJSON(json) {
        if (typeof json === 'string') json = JSON.parse(json);
        return new DfmCase(json);
    }
}

export default DfmCase;
